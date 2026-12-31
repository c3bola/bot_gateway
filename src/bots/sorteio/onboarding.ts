import { Context, Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { ClubPlan } from '../../core/api/types';
import { once } from '../../core/cache';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { respond } from '../../core/telegram/customCommands';
import { esc, formatMoney, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, editHtml, IncomingMessage, isPrivateChat, keyboard, mediaOf, privateLink, repliedMessage, replyHtml, toUser, withRetry } from '../../core/telegram/message';

const RECEIPT_WAIT_SECONDS = 10 * 60;
const PERIODS = [['mensal', 1], ['trimestral', 3], ['semestral', 6], ['anual', 12]] as const;

/** Só entra na resposta de quem acabou de enviar um comprovante. */
const RECEIPT_TIP = '💡 <b>Dica:</b> se você me enviar aqui o <b>ID da transação</b> do comprovante, a sua assinatura é liberada <b>na hora</b>, sem esperar um administrador. É só na primeira vez.';
const registerButton = () => keyboard([[button('🤖 Como liberar sozinho', 'mp_reg_start')]]);

/** Preço de cada plano por período; sem planos com preço, o valor mínimo do Clubinho. */
export function planTable(plans: ClubPlan[], baseValue: number): string {
  const priced = plans.filter((plan) => plan.monthlyPrice !== null);
  const rows = priced.length ? priced.map((plan) => ({ name: plan.name, monthly: plan.monthlyPrice! })) : [{ name: 'Clubinho', monthly: baseValue }];
  return rows.map(({ name, monthly }) => `• <b>${esc(name)}</b>\n   ${PERIODS.map(([label, months]) => `${label}: ${formatMoney(monthly * months)}`).join(' · ')}`).join('\n');
}

/** `/start` no privado: o que é o bot, os planos e como ativar a assinatura. */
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
    `🧾 <b>Comprovante para liberar</b>\n\n<b>👤 Pessoa:</b> ${mentionUser(user)}${user.username ? ` (@${esc(user.username)})` : ''}\n<b>🆔 ID:</b> ${runtime.userTag(user.id)}\n`
    + `<b>🤖 Conta já reconhecida:</b> ${isLinked ? 'sim (o PIX pode ter vindo de outra)' : 'não'}\n\n`
    + 'Para liberar: encaminhe o comprovante acima para mim no privado e responda a ele com <code>/sub</code> ou <code>/sub meses#valor</code>.',
    undefined, { actorId: user.id, summary: `Comprovante enviado por ${user.firstName}` });
  await respond(ctx, runtime, 'paguei/sent', { tip: isLinked ? '' : RECEIPT_TIP }, isLinked ? undefined : registerButton());
}

/** `/paguei` e o botão "Já paguei": o ID da transação libera na hora, e a próxima foto ou arquivo desta conversa é o comprovante. */
export async function showPaid(ctx: Context, runtime: BotRuntime): Promise<void> {
  const { profile, accounts } = await runtime.registrationStatus(ctx.from!.id);
  waiting.set(pendingKey(runtime, ctx.from!.id), Date.now() + RECEIPT_WAIT_SECONDS * 1000);
  await respond(ctx, runtime, 'paguei',
    { accounts: accounts.length ? `✅ <b>Contas já reconhecidas:</b>\n${accounts.map((label) => `• ${esc(label)}`).join('\n')}` : '' },
    // O cadastro antigo não é mais usado, mas quem o fez continua podendo apagar.
    profile ? keyboard([[button('🗑️ Apagar o meu nome e CPF', 'mp_reg_delete')]]) : undefined);
}

export function paidCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    paguei: async (ctx, { message }) => {
      const replied = repliedMessage(message);
      if (replied && mediaOf(replied)) return submitReceipt(ctx, runtime, replied);
      if (isPrivateChat(ctx)) return showPaid(ctx, runtime);
      await replyHtml(ctx, '✅ <b>Já fez o PIX?</b>\n\nO que você envia no grupo todos veem, então libere a sua assinatura no meu privado. Se o comprovante já está aqui, responda a ele com /paguei.',
        keyboard([[{ text: '✅ Liberar a minha assinatura', url: privateLink(ctx, 'paguei') }]]));
    },
  };
}

/** Foto com `/paguei` (ou os nomes antigos) na legenda, ou a primeira foto depois do comando. Verdadeiro quando tratou a mensagem. */
export async function handleReceiptMessage(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<boolean> {
  if (ctx.chat?.type !== 'private' || !message.from || !mediaOf(message)) return false;
  const key = pendingKey(runtime, message.from.id);
  const captioned = /^\/(paguei|comprovante|recibo)(@\w+)?\b/i.test(message.caption ?? '');
  if (!captioned && (waiting.get(key) ?? 0) < Date.now()) return false;
  await submitReceipt(ctx, runtime, message);
  return true;
}

/** Os botões da dica que o bot mandava sozinho no privado continuam nas conversas antigas. */
export function registerOldTipButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^mp_tip_(?:off|on)$/, 'community', async (ctx) => {
    await editHtml(ctx, '🔕 <b>Este aviso não existe mais.</b>\n\nNenhum cadastro é necessário. Para assinar o Clubinho, use /pix.');
  });
}
