import { Context } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { CommandHandler } from '../../core/telegram/commands';
import { esc, fullName, mentionUser } from '../../core/telegram/html';
import { IncomingMessage, repliedMessage, replyHtml, threadOf, toUser } from '../../core/telegram/message';
import { renderTemplate, sendTemplate } from '../../core/telegram/templates';

/** Responde à primeira `#palavra` cadastrada. Se a mensagem for uma resposta, o extra vai para quem foi respondido. */
export async function answerExtra(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<void> {
  const keyword = /#([\p{L}\p{N}_-]+)/u.exec(message.text ?? message.caption ?? '')?.[1]?.toLowerCase();
  const extra = keyword && (await runtime.extras()).find((item) => item.keyword === keyword);
  if (!extra) return;
  const replied = repliedMessage(message);
  const person = toUser(replied?.from ?? message.from!);
  const { html, buttons } = renderTemplate(extra.text ?? '', {
    user: mentionUser(person), username: person.username ? `@${person.username}` : esc(fullName(person)), userid: person.id });
  const media = extra.mediaType && extra.telegramFileId ? { type: extra.mediaType, fileId: extra.telegramFileId } : null;
  await sendTemplate(ctx.telegram, message.chat.id, { html, buttons, media }, { replyTo: (replied ?? message).message_id, threadId: threadOf(message) });
}

export function extraCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    extralist: async (ctx) => {
      const extras = await runtime.extras();
      await replyHtml(ctx, extras.length
        ? `#️⃣ <b>Extras disponíveis</b> (${extras.length})\n\n${extras.map((item) => `#${esc(item.keyword)}`).join(', ').slice(0, 3900)}` : '📭 Nenhum extra cadastrado.');
    },
  };
}
