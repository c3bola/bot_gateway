import { Context } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { CommandHandler } from '../../core/telegram/commands';
import { esc, fullName, mentionUser } from '../../core/telegram/html';
import { IncomingMessage, repliedMessage, replyHtml, threadOf, toUser } from '../../core/telegram/message';
import { renderTemplate, sendTemplate } from '../../core/telegram/templates';
import { PROMOTION_TAGS } from './promotions';

/** Todas as `#palavras` da mensagem, na ordem. Uma hashtag qualquer antes do atalho não impede a resposta. */
export const hashtags = (text: string): string[] => [...text.matchAll(/#([\p{L}\p{N}_-]+)/gu)].map((match) => match[1].toLowerCase());

/** Responde à primeira `#palavra` cadastrada. Se a mensagem for uma resposta, o extra vai para quem foi respondido. */
export async function answerExtra(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<void> {
  const keywords = hashtags(message.text ?? message.caption ?? '').filter((keyword) => !PROMOTION_TAGS.includes(keyword));
  if (!keywords.length) return;
  const extras = new Map((await runtime.extras()).map((item) => [item.keyword, item]));
  const extra = keywords.map((keyword) => extras.get(keyword)).find(Boolean);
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
