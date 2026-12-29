import { Context, Telegraf } from 'telegraf';
import { respond } from '../../core/telegram/customCommands';
import { BotRuntime } from '../../core/api/runtime';
import { redisClient } from '../../core/redis';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { esc } from '../../core/telegram/html';
import { button, editHtml, IncomingMessage, isPrivateChat, keyboard, privateLink, replyHtml, toUser } from '../../core/telegram/message';

type Step = 'name' | 'cpf' | 'email' | 'confirm';

interface RegistrationDraft {
  step: Step;
  fullName?: string;
  cpf?: string;
  email?: string | null;
}

const DRAFT_TTL_SECONDS = 900; // 15 minutos
const localDrafts = new Map<string, { draft: RegistrationDraft; expiresAt: number }>();

const draftKey = (botId: string, userId: number): string => `fnbr:mp:reg:${botId}:${userId}`;

export async function getDraft(botId: string, userId: number): Promise<RegistrationDraft | null> {
  const key = draftKey(botId, userId);
  try {
    const raw = await redisClient.get(key);
    if (raw) return JSON.parse(raw) as RegistrationDraft;
  } catch {
    // Fallback em memória caso Redis oscile
  }
  const local = localDrafts.get(key);
  if (!local) return null;
  if (local.expiresAt <= Date.now()) {
    localDrafts.delete(key);
    return null;
  }
  return local.draft;
}

async function setDraft(botId: string, userId: number, draft: RegistrationDraft): Promise<void> {
  const key = draftKey(botId, userId);
  localDrafts.set(key, { draft, expiresAt: Date.now() + DRAFT_TTL_SECONDS * 1000 });
  await redisClient.set(key, JSON.stringify(draft), { EX: DRAFT_TTL_SECONDS }).catch(() => undefined);
}

async function clearDraft(botId: string, userId: number): Promise<void> {
  const key = draftKey(botId, userId);
  localDrafts.delete(key);
  await redisClient.del(key).catch(() => undefined);
}

const stripDigits = (value: string): string => value.replace(/\D/g, '');

function isValidCpf(raw: string): boolean {
  const digits = stripDigits(raw);
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;
  const calc = (sliceLen: number): number => {
    let sum = 0;
    for (let i = 0; i < sliceLen; i += 1) sum += Number(digits[i]) * (sliceLen + 1 - i);
    const mod = (sum * 10) % 11;
    return mod === 10 ? 0 : mod;
  };
  return calc(9) === Number(digits[9]) && calc(10) === Number(digits[10]);
}

function maskCpf(raw: string): string {
  const digits = stripDigits(raw);
  if (digits.length !== 11) return '***.***.***-**';
  return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
}

const isValidEmail = (raw: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());

const cancelKeyboard = () => keyboard([[button('❌ Cancelar cadastro', 'mp_reg_cancel')]]);
const emailKeyboard = () => keyboard([[button('⏭️ Pular e-mail', 'mp_reg_skip_email')], [button('❌ Cancelar cadastro', 'mp_reg_cancel')]]);
const confirmKeyboard = () => keyboard([
  [button('✅ Confirmar e salvar', 'mp_reg_confirm')],
  [button('✏️ Refazer', 'mp_reg_restart'), button('❌ Cancelar', 'mp_reg_cancel')],
]);

function confirmMessage(draft: RegistrationDraft): string {
  return `📋 <b>Confirme seus dados para PIX automático</b>\n\n`
    + `👤 <b>Nome:</b> ${esc(draft.fullName)}\n`
    + `🪪 <b>CPF:</b> <code>${esc(maskCpf(draft.cpf ?? ''))}</code>\n`
    + `📧 <b>E-mail:</b> ${draft.email ? esc(draft.email) : '<i>Não informado</i>'}\n\n`
    + '🔒 <i>Seu CPF é armazenado apenas de forma mascarada e criptografada (hash) para cruzar com os dados enviados pelo Mercado Pago.</i>\n\n'
    + 'Os dados acima estão corretos?';
}

export async function beginRegistration(ctx: Context, runtime: BotRuntime, edit = false): Promise<void> {
  await setDraft(runtime.botId, ctx.from!.id, { step: 'name' });
  const text = '📝 <b>Cadastro PIX Automático (Etapa 1/3)</b>\n\n'
    + 'Envie o <b>nome completo (nome e sobrenome)</b> exatamente como aparece na conta bancária que você usa para fazer PIX:\n\n'
    + '<i>Exemplo: João Pedro da Silva</i>';
  if (edit && ctx.callbackQuery) await editHtml(ctx, text, cancelKeyboard());
  else await replyHtml(ctx, text, cancelKeyboard());
}

export function mercadoPagoCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    cadastro: (ctx) => startRegistration(ctx, runtime),
  };
}

/** `/cadastro` e `/start cadastro`, o caminho de quem começou num grupo. */
export async function startRegistration(ctx: Context, runtime: BotRuntime): Promise<void> {
  const existing = await runtime.mercadoPagoProfile(ctx.from!.id);
  if (existing) {
    await clearDraft(runtime.botId, ctx.from!.id);
    await respond(ctx, runtime, 'cadastro', { full_name: esc(existing.fullName), cpf: esc(existing.cpfMasked), email: existing.email ? esc(existing.email) : '<i>Não informado</i>' },
      keyboard([
        [button('✏️ Atualizar dados', 'mp_reg_restart')],
        [button('🗑️ Remover cadastro', 'mp_reg_delete')],
      ]));
    return;
  }
  if (!isPrivateChat(ctx)) {
    await replyHtml(ctx, '📝 <b>Cadastro PIX Automático</b>\n\nVou pedir o seu nome e o seu CPF. O que você escreve no grupo todos veem, então continue no meu privado:',
      keyboard([[{ text: '📝 Fazer o cadastro', url: privateLink(ctx, 'cadastro') }]]));
    return;
  }
  await beginRegistration(ctx, runtime, false);
}

export function registerMercadoPagoRegistrationButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^mp_reg_start$/, 'community', async (ctx) => {
    if (ctx.chat?.type !== 'private') return ctx.answerCbQuery(undefined, { url: privateLink(ctx, 'cadastro') });
    const existing = await runtime.mercadoPagoProfile(ctx.from!.id);
    if (existing) {
      await clearDraft(runtime.botId, ctx.from!.id);
      await replyHtml(ctx,
        `✅ <b>Você já possui cadastro PIX automático!</b>\n\n`
        + `👤 <b>Nome:</b> ${esc(existing.fullName)}\n`
        + `🪪 <b>CPF:</b> <code>${esc(existing.cpfMasked)}</code>\n`
        + `📧 <b>E-mail:</b> ${existing.email ? esc(existing.email) : '<i>Não informado</i>'}`,
        keyboard([
          [button('✏️ Atualizar dados', 'mp_reg_restart')],
          [button('🗑️ Remover cadastro', 'mp_reg_delete')],
        ]));
      return;
    }
    await beginRegistration(ctx, runtime, false);
  });

  registerAction(bot, runtime, /^mp_reg_restart$/, 'community', async (ctx) => {
    if (!isPrivateChat(ctx)) return ctx.answerCbQuery(undefined, { url: privateLink(ctx, 'refazer') });
    await beginRegistration(ctx, runtime, true);
  });

  registerAction(bot, runtime, /^mp_reg_cancel$/, 'community', async (ctx) => {
    await clearDraft(runtime.botId, ctx.from!.id);
    await editHtml(ctx, '❌ Cadastro cancelado. Quando quiser retomar, use /cadastro.');
  });

  registerAction(bot, runtime, /^mp_reg_skip_email$/, 'community', async (ctx) => {
    const draft = await getDraft(runtime.botId, ctx.from!.id);
    if (!draft || draft.step !== 'email' || !draft.fullName || !draft.cpf) {
      return ctx.answerCbQuery('⚠️ Cadastro expirado. Use /cadastro para começar novamente.', { show_alert: true });
    }
    const next: RegistrationDraft = { ...draft, email: null, step: 'confirm' };
    await setDraft(runtime.botId, ctx.from!.id, next);
    await editHtml(ctx, confirmMessage(next), confirmKeyboard());
  });

  registerAction(bot, runtime, /^mp_reg_confirm$/, 'community', async (ctx) => {
    const draft = await getDraft(runtime.botId, ctx.from!.id);
    if (!draft || draft.step !== 'confirm' || !draft.fullName || !draft.cpf) {
      return ctx.answerCbQuery('⚠️ Cadastro expirado. Use /cadastro para começar novamente.', { show_alert: true });
    }
    const saved = await runtime.saveMercadoPagoProfile({
      user: toUser(ctx.from!),
      fullName: draft.fullName,
      cpf: draft.cpf,
      email: draft.email ?? null,
    });
    await clearDraft(runtime.botId, ctx.from!.id);
    await editHtml(ctx,
      `🎉 <b>Cadastro PIX salvo com sucesso!</b>\n\n`
      + `👤 <b>Nome:</b> ${esc(saved.fullName)}\n`
      + `🪪 <b>CPF:</b> <code>${esc(saved.cpfMasked)}</code>\n`
      + `📧 <b>E-mail:</b> ${saved.email ? esc(saved.email) : '<i>Não informado</i>'}\n\n`
      + '💡 Agora, quando você fizer um PIX usando /pix, detectaremos seu pagamento automaticamente e enviaremos aqui as opções de plano para você escolher!');
  });

  registerAction(bot, runtime, /^mp_reg_delete$/, 'community', async (ctx) => {
    await clearDraft(runtime.botId, ctx.from!.id);
    await runtime.deleteMercadoPagoProfile(ctx.from!.id);
    await editHtml(ctx, '🗑️ Seu cadastro PIX automático foi removido. Se quiser cadastrar novamente, use /cadastro.');
  });
}

/** Captura respostas de texto no privado quando a pessoa está no meio do fluxo de `/cadastro`. */
export async function handleMercadoPagoRegistrationMessage(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<boolean> {
  if (ctx.chat?.type !== 'private' || !message.from || message.from.is_bot) return false;
  const text = message.text?.trim();
  if (!text || text.startsWith('/')) return false;

  const draft = await getDraft(runtime.botId, message.from.id);
  if (!draft) return false;

  if (draft.step === 'name') {
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (normalized.split(' ').length < 2 || normalized.length < 5 || normalized.length > 160) {
      await replyHtml(ctx, '⚠️ Informe seu <b>nome e sobrenome</b> completos (como aparece no banco).', cancelKeyboard());
      return true;
    }
    await setDraft(runtime.botId, message.from.id, { ...draft, fullName: normalized, step: 'cpf' });
    await replyHtml(ctx,
      '🪪 <b>Cadastro PIX Automático (Etapa 2/3)</b>\n\n'
      + 'Agora envie seu <b>CPF</b> (11 números, com ou sem pontuação):\n\n'
      + '🔒 <i>Usamos os dígitos centrais e hash criptográfico para identificar o CPF mascarado (<code>***.000.000-**</code>) enviado pelo Mercado Pago.</i>',
      cancelKeyboard());
    return true;
  }

  if (draft.step === 'cpf') {
    if (!isValidCpf(text)) {
      await replyHtml(ctx, '❌ <b>CPF inválido.</b> Confira os 11 dígitos e envie novamente:', cancelKeyboard());
      return true;
    }
    const digits = stripDigits(text);
    await setDraft(runtime.botId, message.from.id, { ...draft, cpf: digits, step: 'email' });
    await replyHtml(ctx,
      '📧 <b>Cadastro PIX Automático (Etapa 3/3)</b>\n\n'
      + 'Informe o <b>e-mail</b> usado na sua conta bancária/Mercado Pago (opcional, mas ajuda na identificação caso haja homônimos).\n\n'
      + 'Se preferir, toque em <b>Pular e-mail</b> abaixo:',
      emailKeyboard());
    return true;
  }

  if (draft.step === 'email') {
    if (!isValidEmail(text)) {
      await replyHtml(ctx, '❌ <b>E-mail inválido.</b> Envie um endereço válido ou toque em <b>Pular e-mail</b>:', emailKeyboard());
      return true;
    }
    const next: RegistrationDraft = { ...draft, email: text.trim().toLowerCase(), step: 'confirm' };
    await setDraft(runtime.botId, message.from.id, next);
    await replyHtml(ctx, confirmMessage(next), confirmKeyboard());
    return true;
  }

  if (draft.step === 'confirm') {
    await replyHtml(ctx, '👆 Use os botões acima para <b>Confirmar</b>, <b>Refazer</b> ou <b>Cancelar</b> o cadastro.');
    return true;
  }

  return false;
}
