import { Context } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Community } from '../../core/api/types';
import { CommandHandler } from '../../core/telegram/commands';
import { mediaSource } from '../../core/telegram/customCommands';
import { esc, fullName, mentionUser, splitText, staffName } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { IncomingMessage, mediaOf, repliedMessage, replyHtml, sendExtra, threadOf, toUser } from '../../core/telegram/message';
import { renderTemplate, sendTemplate, toHtml } from '../../core/telegram/templates';
import { ADMIN_CALLS, callAdmins, findAdminExtra } from './admin-call';
import { PROMOTION_TAGS } from './promotions';

/** Todas as `#palavras` da mensagem, na ordem. Uma hashtag qualquer antes do atalho não impede a resposta. */
export const hashtags = (text: string): string[] => [...text.matchAll(/#([\p{L}\p{N}_-]+)/gu)].map((match) => match[1].toLowerCase());

/** Responde à primeira `#palavra` cadastrada. Se a mensagem for uma resposta, o extra vai para quem foi respondido. */
export async function answerExtra(ctx: Context, runtime: BotRuntime, group: Community, message: IncomingMessage): Promise<void> {
  const keywords = hashtags(message.text ?? message.caption ?? '').filter((keyword) => !PROMOTION_TAGS.includes(keyword));
  if (!keywords.length) return;
  const registered = await runtime.extras();
  const extras = new Map(registered.map((item) => [item.keyword, item]));
  const adminExtra = findAdminExtra(registered);
  if (adminExtra) for (const keyword of ADMIN_CALLS) extras.set(keyword, adminExtra);
  const keyword = keywords.find((item) => extras.has(item));
  if (!keyword) return;
  const extra = extras.get(keyword)!;
  if (ADMIN_CALLS.includes(keyword)) return callAdmins(ctx, runtime, group, message, extra);
  const replied = repliedMessage(message);
  const person = toUser(replied?.from ?? message.from!);
  const { html, buttons } = renderTemplate(extra.text ?? '', {
    user: mentionUser(person), username: person.username ? `@${person.username}` : esc(fullName(person)), userid: person.id });
  const media = extra.mediaType && extra.telegramFileId ? { type: extra.mediaType, fileId: await mediaSource(extra.telegramFileId) } : null;
  await sendTemplate(ctx.telegram, message.chat.id, { html, buttons, media }, { replyTo: (replied ?? message).message_id, threadId: threadOf(message) });
}

const keywordOf = (args: string): string => (args.split(/\s+/)[0] ?? '').replace(/^#/, '').toLowerCase();

const logExtra = (ctx: Context, runtime: BotRuntime, title: string, keyword: string) => sendLog(ctx.telegram, runtime, 'extra',
  `#EXTRA ${title}\n\n<b>#️⃣ Palavra:</b> #${esc(keyword)}\n<b>👮 Admin:</b> ${staffName(toUser(ctx.from!))}`, undefined, { actorId: ctx.from!.id });

export function extraCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    extralist: async (ctx, { message }) => {
      const extras = await runtime.extras();
      if (!extras.length) return replyHtml(ctx, '📭 Nenhum extra cadastrado.');
      const lines = [`#️⃣ <b>Extras disponíveis</b> (${extras.length})`, '', ...extras.map((item, index) => `${index + 1}. #${esc(item.keyword)}`)];
      for (const part of splitText(lines)) await ctx.telegram.sendMessage(ctx.chat!.id, part, sendExtra({ replyTo: message.message_id, threadId: threadOf(message) }));
    },

    extra: async (ctx, { args, message }) => {
      const keyword = keywordOf(args);
      const source = repliedMessage(message);
      const media = mediaOf(source);
      const text = source ? toHtml(source) : '';
      if (!keyword || (!text && !media)) return replyHtml(ctx, '❌ <b>Como salvar um extra</b>\n\nResponda à mensagem que deve ser guardada (texto, foto, vídeo, GIF ou figurinha) com:\n<code>/extra palavra</code>');
      const isNew = !(await runtime.extras()).some((item) => item.keyword === keyword);
      await runtime.saveExtra(keyword, { text: text || null, mediaType: media?.type ?? null, telegramFileId: media?.fileId ?? null });
      await logExtra(ctx, runtime, `${isNew ? '➕ <b>Extra criado' : '✏️ <b>Extra atualizado'}</b>`, keyword);
      await replyHtml(ctx, `✅ <b>Extra ${isNew ? 'salvo' : 'atualizado'}!</b>\n\nUse #${esc(keyword)} para ativar este extra.`);
    },

    extradel: async (ctx, { args }) => {
      const keyword = keywordOf(args);
      if (!keyword) return replyHtml(ctx, '❌ Informe o nome: <code>/extradel palavra</code>');
      await runtime.deleteExtra(keyword);
      await logExtra(ctx, runtime, '🗑️ <b>Extra removido</b>', keyword);
      await replyHtml(ctx, `✅ Extra #${esc(keyword)} removido.`);
    },
  };
}
