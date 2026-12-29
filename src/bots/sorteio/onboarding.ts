import { Context, Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { ClubPlan } from '../../core/api/types';
import { once } from '../../core/cache';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { respond } from '../../core/telegram/customCommands';
import { esc, formatMoney, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, editHtml, IncomingMessage, isPrivateChat, keyboard, mediaOf, messageOf, privateLink, repliedMessage, replyHtml, sendPrivate, toUser, withRetry } from '../../core/telegram/message';
import { hasPixId } from './mp.registration';

/** Intervalo mínimo entre duas dicas para a mesma pessoa: junta as interações seguidas numa só. */
export const NUDGE_SECONDS = 10 * 60;
const RECEIPT_WAIT_SECONDS = 10 * 60;
const PERIODS = [['mensal', 1], ['trimestral', 3], ['semestral', 6], ['anual', 12]] as const;

const NUDGE = '💡 <b>Dica:</b> depois de pagar o Clubinho, me envie aqui o <b>ID da transação</b> do comprovante e a sua assinatura é liberada <b>na hora</b>, sem esperar um administrador. É só na primeira vez. Veja como em /cadastro.';
const registerButton = () => keyboard([[button('🤖 Como liberar sozinho', 'mp_reg_start')]]);
const nudgeButtons = () => keyboard([[button('🤖 Como liberar sozinho', 'mp_reg_start')], [button('🔕 Não avisar mais', 'mp_tip_off')]]);

/** Preço de cada plano por período; sem planos com preço, o valor mínimo do Clubinho. */
export function planTable(plans: ClubPlan[], baseValue: number): string {
  const priced = plans.filter((plan) => plan.monthlyPrice !== null);
  const rows = priced.length ? priced.map((plan) => ({ name: plan.name, monthly: plan.monthlyPrice! })) : [{ name: 'Clubinho', monthly: baseValue }];
  return rows.map(({ name, monthly }) => `• <b>${esc(name)}</b>\n   ${PERIODS.map(([label, months]) => `${label}: ${formatMoney(monthly * months)}`).join(' · ')}`).join('\n');
}

/** `/start` no privado: o que é o bot, os planos e os dois jeitos de ativar a assinatura. */
export async function sendWelcome(ctx: Context, runtime: BotRuntime): Promise<void> {
  const [config, plans, { accounts }] = await Promise.all([runtime.cashConfig(), runtime.clubPlans(), runtime.registrationStatus(ctx.from!.id)]);
  await respond(ctx, runtime, 'help/start', {
    first_name: esc(ctx.from!.first_name), plans: planTable(plans, config.baseValue),
    automatic: accounts.length
      ? '✅ <b>Liberação automática ativa:</b> quando o seu PIX chegar, eu reconheço o pagamento e libero aqui mesmo.'
      : '🤖 <b>Liberação automática:</b> depois de pagar, me envie aqui o <b>ID da transação</b> que aparece no comprovante. Só na primeira vez: depois eu reconheço a sua conta.',
  }, accounts.length ? undefined : registerButton());
}

const pendingKey = (runtime: BotRuntime, userId: number) => `receipt-wait:${runtime.botId}:${userId}`;
const waiting = new Map<string, number>();

/** O comprovante vai para o canal de assinaturas da equipe, encaminhado: quem libera usa o /sub de sempre. */
async function submitReceipt(ctx: Context, runtime: BotRuntime, receipt: IncomingMessage): Promise<void> {
  const media = mediaOf(receipt);
  waiting.delete(pendingKey(runtime, ctx.from!.id));
  if (media?.type !== 'photo' && media?.type !== 'document') {
    await replyHtml(ctx, '❌ Envie o comprovante como <b>foto</b> ou <b>arquivo</b> (PDF ou imagem).');
    return;
  }
  if (!await once(`receipt:${runtime.botId}:${media.uniqueId}`, 30 * 86_400)) {
    await replyHtml(ctx, 'ℹ️ Este comprovante já foi enviado. Aguarde um administrador.');
    return;
  }
  const user = toUser(ctx.from!);
  const channel = await runtime.channel('log:subscription', 'log');
  if (!channel) {
    await sendLog(ctx.telegram, runtime, 'erro', `⚠️ <b>Comprovante sem destino</b>\n\n${mentionUser(user)} enviou um comprovante, mas falta configurar o canal de logs de assinaturas no painel.`,
      undefined, { outcome: 'failed', actorId: user.id });
    await replyHtml(ctx, '⚠️ O envio de comprovantes ainda não está configurado. Envie o comprovante direto para um administrador.');
    return;
  }
  const isLinked = await runtime.registrationStatus(user.id).then(({ accounts }) => accounts.length > 0).catch(() => false);
  try {
    await withRetry(() => ctx.telegram.forwardMessage(channel.chatId, receipt.chat.id, receipt.message_id, channel.threadId ? { message_thread_id: channel.threadId } : {}));
  } catch (error) {
    console.warn('[Comprovante] O encaminhamento falhou:', error instanceof Error ? error.message : error);
    await replyHtml(ctx, '❌ Não consegui enviar o comprovante agora. Tente de novo em instantes.');
    return;
  }
  await sendLog(ctx.telegram, runtime, 'subscription',
    `🧾 <b>Comprovante para liberar</b>\n\n<b>👤 Pessoa:</b> ${mentionUser(user)}${user.username ? ` (@${esc(user.username)})` : ''}\n<b>🆔 ID:</b> <code>${user.id}</code>\n`
    + `<b>🤖 Conta já reconhecida:</b> ${isLinked ? 'sim (o PIX pode ter vindo de outra)' : 'não'}\n\n`
    + 'Para liberar: encaminhe o comprovante acima para mim no privado e responda a ele com <code>/sub</code> ou <code>/sub meses#valor</code>.',
    undefined, { actorId: user.id, summary: `Comprovante enviado por ${user.firstName}` });
  await respond(ctx, runtime, 'comprovante/sent', { tip: isLinked ? '' : NUDGE }, isLinked ? undefined : registerButton());
}

/** A próxima foto ou arquivo que a pessoa enviar no privado é o comprovante. */
export async function waitForReceipt(ctx: Context, runtime: BotRuntime): Promise<void> {
  waiting.set(pendingKey(runtime, ctx.from!.id), Date.now() + RECEIPT_WAIT_SECONDS * 1000);
  await respond(ctx, runtime, 'comprovante');
}

export function receiptCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    comprovante: async (ctx, { message }) => {
      const replied = repliedMessage(message);
      if (replied && mediaOf(replied)) return submitReceipt(ctx, runtime, replied);
      if (!isPrivateChat(ctx)) {
        await replyHtml(ctx, '🧾 <b>Envio do comprovante</b>\n\nO que você envia no grupo todos veem: mande o comprovante no meu privado. Se ele já está aqui, responda à foto com /comprovante.',
          keyboard([[{ text: '🧾 Enviar o comprovante', url: privateLink(ctx, 'comprovante') }]]));
        return;
      }
      await waitForReceipt(ctx, runtime);
    },
  };
}

/** Foto com `/comprovante` na legenda, ou a primeira foto depois do comando. Verdadeiro quando tratou a mensagem. */
export async function handleReceiptMessage(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<boolean> {
  if (ctx.chat?.type !== 'private' || !message.from || !mediaOf(message)) return false;
  const key = pendingKey(runtime, message.from.id);
  const captioned = /^\/(comprovante|recibo)(@\w+)?\b/i.test(message.caption ?? '');
  if (!captioned && (waiting.get(key) ?? 0) < Date.now()) return false;
  await submitReceipt(ctx, runtime, message);
  return true;
}

/** O botão da dica que a desliga, e o que a liga de novo. A escolha fica no banco e vale também nas cópias do bot. */
export function registerReminderButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^mp_tip_off$/, 'community', async (ctx) => {
    await runtime.setRegistrationReminders(toUser(ctx.from!), false);
    await editHtml(ctx, '🔕 <b>Pronto!</b> Não vou mais avisar sobre a liberação automática.\n\nSe mudar de ideia, use /cadastro quando quiser.', keyboard([[button('🔔 Voltar a avisar', 'mp_tip_on')]]));
  });
  registerAction(bot, runtime, /^mp_tip_on$/, 'community', async (ctx) => {
    await runtime.setRegistrationReminders(toUser(ctx.from!), true);
    await editHtml(ctx, NUDGE, nudgeButtons());
  });
}

/** O que não leva a dica: o próprio cadastro e o que já explica como fazê-lo. */
const SKIP = /^\/(start|cadastro|cadastropix|cadastro_pix|comprovante|recibo)\b/i;

/**
 * Depois de cada interação com o bot, quem ainda não tem uma conta reconhecida recebe no privado a dica de como liberar sozinho.
 * Interações seguidas dentro de alguns minutos geram uma dica só, e quem a desligou não recebe mais.
 */
export function nudgeRegistration(bot: Telegraf, runtime: BotRuntime): void {
  bot.use(async (ctx, next) => {
    await next();
    const user = ctx.from;
    if (!user || user.is_bot || (!ctx.message && !ctx.callbackQuery) || ctx.state.isForAnotherBot) return;
    const message = messageOf(ctx);
    const text = message?.text ?? message?.caption ?? '';
    if (SKIP.test(text) || hasPixId(text)) return;
    const data = ctx.callbackQuery && 'data' in ctx.callbackQuery ? ctx.callbackQuery.data : '';
    if (data.startsWith('mp_')) return;
    try {
      if (!await once(`mp-nudge:${runtime.botId}:${user.id}`, NUDGE_SECONDS)) return;
      const { accounts, remindersEnabled } = await runtime.registrationStatus(user.id);
      if (accounts.length || !remindersEnabled) return;
      await sendPrivate(ctx.telegram, user.id, NUDGE, nudgeButtons());
    } catch (error) {
      console.warn('[Liberação] A dica não foi enviada:', error instanceof Error ? error.message : error);
    }
  });
}
