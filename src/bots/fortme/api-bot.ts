import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { registerCommands } from '../../core/telegram/commands';
import { messageOf, parseCommand } from '../../core/telegram/message';
import { handleCallback, handleCommand } from './fortme.handlers';

/** Bot que só mostra o que a API devolve. `api` é o caminho dele: `<api>/commands/{comando}` e `<api>/callbacks`. */
export function setupApiBot(bot: Telegraf, runtime: BotRuntime, api: string): void {
  bot.use(async (ctx, next) => {
    const command = ctx.from && !ctx.from.is_bot ? parseCommand(messageOf(ctx)?.text, ctx.me) : null;
    if (!command || !await handleCommand(ctx, runtime, command, api)) return next();
  });
  // Sem comandos próprios aqui: só os criados no painel, que a API responde com 404.
  registerCommands(bot, runtime, {});
  bot.on('callback_query', (ctx) => 'data' in ctx.callbackQuery ? handleCallback(ctx, runtime, ctx.callbackQuery.data, api) : undefined);
}
