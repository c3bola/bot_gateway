import { Context, Telegraf } from 'telegraf';
import { ApiError } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { respond } from '../../core/telegram/customCommands';
import { esc, formatMoney } from '../../core/telegram/html';
import { button, editHtml, IncomingMessage, isPrivateChat, keyboard, privateLink, replyHtml, toUser } from '../../core/telegram/message';

/** ID da transação Pix: E, banco e data (20 dígitos) e 11 caracteres. Quem confere de verdade é a API. */
const PIX_ID = /(?:^|[^A-Za-z0-9]|PIX)E\d{20}\s?[A-Za-z0-9]{11}(?![A-Za-z0-9])/i;

export const hasPixId = (text = ''): boolean => PIX_ID.test(text);

export function mercadoPagoCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    cadastro: (ctx) => startRegistration(ctx, runtime),
  };
}

/** `/cadastro` e `/start cadastro`: como informar o ID do primeiro Pix. O Mercado Pago não diz quem pagou, então nome e CPF não servem. */
export async function startRegistration(ctx: Context, runtime: BotRuntime): Promise<void> {
  if (!isPrivateChat(ctx)) {
    await replyHtml(ctx, '🤖 <b>Liberação automática</b>\n\nVou pedir o ID da transação do seu PIX. O que você escreve no grupo todos veem, então continue no meu privado:',
      keyboard([[{ text: '🤖 Informar o meu PIX', url: privateLink(ctx, 'cadastro') }]]));
    return;
  }
  const { profile, accounts } = await runtime.registrationStatus(ctx.from!.id);
  await respond(ctx, runtime, 'cadastro',
    { accounts: accounts.length ? `✅ <b>Contas já reconhecidas:</b>\n${accounts.map((label) => `• ${esc(label)}`).join('\n')}` : '' },
    // O cadastro antigo não é mais usado, mas quem o fez continua podendo apagar.
    profile ? keyboard([[button('🗑️ Apagar o meu nome e CPF', 'mp_reg_delete')]]) : undefined);
}

export function registerMercadoPagoRegistrationButtons(bot: Telegraf, runtime: BotRuntime): void {
  // Os outros nomes são de botões do cadastro antigo, que continuam nas conversas.
  registerAction(bot, runtime, /^mp_reg_(?:start|restart|cancel|skip_email|confirm)$/, 'community', async (ctx) => {
    if (!isPrivateChat(ctx)) return ctx.answerCbQuery(undefined, { url: privateLink(ctx, 'cadastro') });
    await startRegistration(ctx, runtime);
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
