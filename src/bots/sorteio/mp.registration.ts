import { Context, Telegraf } from 'telegraf';
import { ApiError } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { registerAction } from '../../core/telegram/commands';
import { esc, formatMoney } from '../../core/telegram/html';
import { editHtml, IncomingMessage, isPrivateChat, privateLink, replyHtml, toUser } from '../../core/telegram/message';
import { showPaid } from './onboarding';

/** ID da transação Pix: E, banco e data (20 dígitos) e 11 caracteres. Quem confere de verdade é a API. */
const PIX_ID = /(?:^|[^A-Za-z0-9]|PIX)E\d{20}\s?[A-Za-z0-9]{11}(?![A-Za-z0-9])/i;

export const hasPixId = (text = ''): boolean => PIX_ID.test(text);

export function registerMercadoPagoRegistrationButtons(bot: Telegraf, runtime: BotRuntime): void {
  // Os outros nomes são de botões do cadastro antigo, que continuam nas conversas.
  registerAction(bot, runtime, /^mp_reg_(?:start|restart|cancel|skip_email|confirm)$/, 'community', async (ctx) => {
    if (!isPrivateChat(ctx)) return ctx.answerCbQuery(undefined, { url: privateLink(ctx, 'paguei') });
    await showPaid(ctx, runtime);
  });

  registerAction(bot, runtime, /^mp_reg_delete$/, 'community', async (ctx) => {
    await runtime.deleteMercadoPagoProfile(ctx.from!.id);
    await editHtml(ctx, '🗑️ O seu nome e o seu CPF foram apagados. Os seus PIX continuam reconhecidos pela conta de onde saem.');
  });
}

/** O ID colado no privado, a qualquer momento, com ou sem o texto do comprovante. Verdadeiro quando tratou a mensagem. */
export async function handlePixIdMessage(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<boolean> {
  if (ctx.chat?.type !== 'private' || !message.from || message.from.is_bot) return false;
  const text = message.text?.trim() ?? '';
  if (text.startsWith('/') || !hasPixId(text)) return false;
  try {
    // Só o trecho do ID: o resto do comprovante não interessa.
    const { amount, isSettled } = await runtime.claimMercadoPagoPix(toUser(message.from), PIX_ID.exec(text)![0].trim());
    await replyHtml(ctx, `✅ <b>Encontrei o seu PIX de ${formatMoney(amount)}!</b>\n\n`
      + (isSettled ? 'O seu upgrade já foi confirmado.' : 'Escolha o plano na mensagem que acabei de enviar. Depois disso, eu reconheço os próximos PIX desta conta sozinho.'));
  } catch (error) {
    if (!(error instanceof ApiError && error.isUserFacing)) throw error;
    await replyHtml(ctx, `⚠️ ${esc(error.message)}`);
  }
  return true;
}
