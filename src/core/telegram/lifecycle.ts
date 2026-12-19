import { Telegraf } from 'telegraf';
import { BotRuntime } from '../api/runtime';
import { toChat, toUser } from './message';
import { describeMember, reportPresence } from './presence';

/** Mantém a API informada de em quais grupos este bot está. A saída de um bot não diz nada sobre os outros. */
export function registerLifecycle(bot: Telegraf, runtime: BotRuntime): void {
  bot.on('my_chat_member', async (ctx) => {
    const { chat, from, date, new_chat_member: member } = ctx.myChatMember;
    const community = toChat(chat);
    if (!community) return;
    const report = describeMember(member);
    if (report.presence === 'present') await runtime.context(toUser(from), community);
    await reportPresence(runtime, chat.id, { source: 'event', at: new Date(date * 1000).toISOString(), ...report });
    await runtime.forgetCommunities();
  });
}
