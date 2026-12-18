import { Telegraf } from 'telegraf';
import { ApiError } from '../api/client';
import { BotRuntime } from '../api/runtime';
import { toChat, toUser } from './message';

/** Mantém a API informada de em quais grupos o bot está. */
export function registerLifecycle(bot: Telegraf, runtime: BotRuntime): void {
  bot.on('my_chat_member', async (ctx) => {
    const { chat, from, new_chat_member: member } = ctx.myChatMember;
    const community = toChat(chat);
    if (!community) return;
    const isPresent = !['left', 'kicked'].includes(member.status);
    if (isPresent) await runtime.context(toUser(from), community);
    await runtime.updateCommunity(chat.id, { status: isPresent ? 'active' : 'kicked' }).catch((error) => {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    });
  });
}
