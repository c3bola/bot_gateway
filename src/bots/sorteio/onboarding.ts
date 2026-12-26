import { Context, Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { ClubPlan } from '../../core/api/types';
import { once } from '../../core/cache';
import { CommandHandler } from '../../core/telegram/commands';
import { esc, formatMoney, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, IncomingMessage, keyboard, mediaOf, messageOf, repliedMessage, replyHtml, requirePrivate, sendPrivate, toUser, withRetry } from '../../core/telegram/message';
import { getDraft } from './mp.registration';

/** Intervalo mínimo entre duas dicas para a mesma pessoa: junta as interações seguidas numa só. */
export const NUDGE_SECONDS = 10 * 60;
const RECEIPT_WAIT_SECONDS = 10 * 60;
const PERIODS = [['mensal', 1], ['trimestral', 3], ['semestral', 6], ['anual', 12]] as const;

const NUDGE = '💡 <b>Dica:</b> cadastre seus dados com /cadastro e a sua assinatura do Clubinho passa a ser liberada <b>automaticamente</b> assim que o PIX chega, sem esperar um administrador. Leva menos de um minuto.';
const registerButton = () => keyboard([[button('📝 Fazer cadastro automático', 'mp_reg_start')]]);

/** Preço de cada plano por período; sem planos com preço, o valor mínimo do Clubinho. */
export function planTable(plans: ClubPlan[], baseValue: number): string {
  const priced = plans.filter((plan) => plan.monthlyPrice !== null);
  const rows = priced.length ? priced.map((plan) => ({ name: plan.name, monthly: plan.monthlyPrice! })) : [{ name: 'Clubinho', monthly: baseValue }];
  return rows.map(({ name, monthly }) => `• <b>${esc(name)}</b>\n   ${PERIODS.map(([label, months]) => `${label}: ${formatMoney(monthly * months)}`).join(' · ')}`).join('\n');
}

/** `/start` no privado: o que é o bot, os planos e os dois jeitos de ativar a assinatura. */
export async function sendWelcome(ctx: Context, runtime: BotRuntime): Promise<void> {
  const [config, plans, profile] = await Promise.all([runtime.cashConfig(), runtime.clubPlans(), runtime.mercadoPagoProfile(ctx.from!.id)]);
  await replyHtml(ctx, `👋 Olá, <b>${esc(ctx.from!.first_name)}</b>!\n\n`
    + 'Eu sou o bot de <b>sorteios</b> e do <b>Clubinho</b> da comunidade Fortnite Brasil.\n\n'
    + '🎁 <b>Sorteios:</b> quando houver um nos grupos, toque em "Participar do sorteio" e aguarde o resultado.\n\n'
    + '⭐ <b>Clubinho:</b> a assinatura que mantém a comunidade e dá benefícios a quem apoia.\n\n'
    + `📦 <b>Planos</b>\n${planTable(plans, config.baseValue)}\n\n`
    + '📅 Dá para pagar <b>3, 6 ou 12 meses</b> de uma vez (trimestral, semestral ou anual): é só enviar o valor total no PIX. Use /pix para ver a chave.\n\n'
    + (profile
      ? '✅ <b>Liberação automática ativa:</b> quando o seu PIX chegar, eu reconheço o pagamento e libero aqui mesmo.\n\n'
      : '🤖 <b>Liberação automática:</b> use /cadastro e informe nome, CPF e e-mail uma única vez. Quando o seu PIX chegar, eu reconheço o pagamento e libero na hora.\n\n')
    + '📝 <b>Prefere não cadastrar?</b> Depois de pagar, envie o comprovante com /comprovante e aguarde um administrador liberar.\n\n'
    + 'ℹ️ /help mostra todos os comandos.', profile ? undefined : registerButton());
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
  const profile = await runtime.mercadoPagoProfile(user.id).catch(() => null);
  try {
    await withRetry(() => ctx.telegram.forwardMessage(channel.chatId, receipt.chat.id, receipt.message_id, channel.threadId ? { message_thread_id: channel.threadId } : {}));
  } catch (error) {
    console.warn('[Comprovante] O encaminhamento falhou:', error instanceof Error ? error.message : error);
    await replyHtml(ctx, '❌ Não consegui enviar o comprovante agora. Tente de novo em instantes.');
    return;
  }
  await sendLog(ctx.telegram, runtime, 'subscription',
    `🧾 <b>Comprovante para liberar</b>\n\n<b>👤 Pessoa:</b> ${mentionUser(user)}${user.username ? ` (@${esc(user.username)})` : ''}\n<b>🆔 ID:</b> <code>${user.id}</code>\n`
    + `<b>🤖 Cadastro automático:</b> ${profile ? 'sim (o PIX pode ter vindo de outra conta)' : 'não'}\n\n`
    + 'Para liberar: encaminhe o comprovante acima para mim no privado e responda a ele com <code>/sub</code> ou <code>/sub meses#valor</code>.',
    undefined, { actorId: user.id, summary: `Comprovante enviado por ${user.firstName}` });
  await replyHtml(ctx, '✅ <b>Comprovante enviado!</b>\n\nUm administrador vai conferir e liberar a sua assinatura. Você recebe o aviso aqui.'
    + (profile ? '' : `\n\n${NUDGE}`), profile ? undefined : registerButton());
}

export function receiptCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    comprovante: async (ctx, { message }) => {
      if (!await requirePrivate(ctx)) return;
      const replied = repliedMessage(message);
      if (replied && mediaOf(replied)) return submitReceipt(ctx, runtime, replied);
      waiting.set(pendingKey(runtime, ctx.from!.id), Date.now() + RECEIPT_WAIT_SECONDS * 1000);
      await replyHtml(ctx, '🧾 <b>Envio do comprovante</b>\n\nEnvie agora a <b>foto</b> ou o <b>PDF</b> do comprovante do PIX. Eu passo para um administrador liberar a sua assinatura.');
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

/** O que não leva a dica: o próprio cadastro e o que já explica como fazê-lo. */
const SKIP = /^\/(start|cadastro|cadastropix|cadastro_pix|comprovante|recibo)\b/i;

/**
 * Depois de cada interação com o bot, quem não tem o cadastro automático recebe no privado a dica para fazer.
 * Interações seguidas dentro de alguns minutos geram uma dica só.
 */
export function nudgeRegistration(bot: Telegraf, runtime: BotRuntime): void {
  bot.use(async (ctx, next) => {
    await next();
    const user = ctx.from;
    if (!user || user.is_bot || (!ctx.message && !ctx.callbackQuery) || ctx.state.isForAnotherBot) return;
    const message = messageOf(ctx);
    if (SKIP.test(message?.text ?? message?.caption ?? '')) return;
    const data = ctx.callbackQuery && 'data' in ctx.callbackQuery ? ctx.callbackQuery.data : '';
    if (data.startsWith('mp_')) return;
    try {
      if (await getDraft(runtime.botId, user.id)) return;
      if (!await once(`mp-nudge:${runtime.botId}:${user.id}`, NUDGE_SECONDS)) return;
      if (await runtime.mercadoPagoProfile(user.id)) return;
      await sendPrivate(ctx.telegram, user.id, NUDGE, registerButton());
    } catch (error) {
      console.warn('[Cadastro] A dica não foi enviada:', error instanceof Error ? error.message : error);
    }
  });
}
