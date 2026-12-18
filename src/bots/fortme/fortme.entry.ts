import { Telegraf } from 'telegraf';
import { apiRequest } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { every, Schedule } from '../../core/jobs/schedule';
import { registerCommands } from '../../core/telegram/commands';
import { messageOf, parseCommand } from '../../core/telegram/message';
import { handleCallback, handleCommand } from './fortme.handlers';
import { edit, send } from './telegram.sender';

/** O FortMe é só interface: a API recebe todo comando e botão e devolve o que mostrar. */
export function setupFortme(bot: Telegraf, runtime: BotRuntime): Schedule[] {
  bot.use(async (ctx, next) => {
    const command = ctx.from && !ctx.from.is_bot ? parseCommand(messageOf(ctx)?.text, ctx.me) : null;
    if (!command || !await handleCommand(ctx, runtime, command)) return next();
  });
  // Sem comandos próprios aqui: só os criados no painel, que a API do FortMe não conhece.
  registerCommands(bot, runtime, {});
  bot.on('callback_query', (ctx) => 'data' in ctx.callbackQuery ? handleCallback(ctx, runtime, ctx.callbackQuery.data) : undefined);
  return [every(60, `duelos de ${runtime.botId}`, () => closeExpiredDuels(bot, runtime))];
}

async function closeExpiredDuels(bot: Telegraf, runtime: BotRuntime): Promise<void> {
  const { duels } = await apiRequest<{ duels: { chatId: number; messageId?: number; text: string }[] }>(
    'POST', '/fortme/internal/duels/expired', { botId: runtime.botId });
  for (const duel of duels) {
    if (duel.messageId) {
      await edit(bot.telegram, { chatId: duel.chatId, messageId: duel.messageId }, 'MessageReplyMarkup', { reply_markup: { inline_keyboard: [] } }).catch(() => undefined);
    }
    await send(bot.telegram, { chatId: duel.chatId, replyTo: duel.messageId }, { type: 'text', text: duel.text }).catch(() => undefined);
  }
}
