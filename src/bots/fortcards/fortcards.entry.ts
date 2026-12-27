import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Schedule } from '../../core/jobs/schedule';
import { apiRequest } from '../../core/api/client';
import { setupApiBot } from '../fortme/api-bot';
import { isInside } from './membership';

/** O FortCards é só interface, como o FortMe: a API responde a todo comando e botão, e as imagens chegam pela mesma fila. */
export function setupFortcards(bot: Telegraf, runtime: BotRuntime): Schedule[] {
  setupApiBot(bot, runtime, '/fortcards-bot');
  // Quem sai do canal de uma missão perde a recompensa. O aviso só adianta a conferência; sem ele, ela acontece mais tarde.
  bot.on('chat_member', async (ctx) => {
    const { old_chat_member: before, new_chat_member: after } = ctx.chatMember;
    if (after.user.is_bot || isInside(before) === isInside(after)) return;
    await apiRequest('POST', '/fortcards-bot/membership-changes', { telegramUserId: after.user.id })
      .catch((error: Error) => console.warn('[FortCards] Entrada ou saída não avisada à API:', error.message));
  });
  return [];
}
