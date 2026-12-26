import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Schedule } from '../../core/jobs/schedule';
import { setupApiBot } from '../fortme/api-bot';

/** O FortCards é só interface, como o FortMe: a API responde a todo comando e botão, e as imagens chegam pela mesma fila. */
export function setupFortcards(bot: Telegraf, runtime: BotRuntime): Schedule[] {
  setupApiBot(bot, runtime, '/fortcards-bot');
  return [];
}
