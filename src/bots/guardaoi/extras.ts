import { Context } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { CommandHandler } from '../../core/telegram/commands';
import { esc, formatDateTime, fullName, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { IncomingMessage, mediaOf, repliedMessage, replyHtml, threadOf, toUser } from '../../core/telegram/message';
import { renderTemplate, sendTemplate, toHtml } from '../../core/telegram/templates';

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
    extra: async (ctx, { args, message }) => {
      const replied = repliedMessage(message);
      const [keyword] = args.split(/\s+/);
      const typed = args.slice(keyword.length).trim();
      if (!keyword || (!replied && !typed)) {
        return replyHtml(ctx, '❌ Responda à mensagem que deseja salvar, ou escreva a resposta:\n\n<code>/extra #regras</code> (respondendo)\n<code>/extra #regras Leia as regras!</code>\n\n'
          + '<b>Variáveis:</b> <code>{{user}}</code>, <code>{{username}}</code>, <code>{{userid}}</code>, <code>{{%}}</code> e <code>{{button:Texto|https://link}}</code>');
      }
      const name = keyword.replace(/^#/, '').toLowerCase();
      const media = replied ? mediaOf(replied) : null;
      const exists = (await runtime.extras()).some((item) => item.keyword === name);
      const text = replied ? toHtml(replied) : typed;
      const saved = await runtime.saveExtra(name, { text: text || null, mediaType: media?.type ?? null, telegramFileId: media?.fileId ?? null });
      await sendLog(ctx.telegram, runtime, 'extra',
        `#EXTRA 📌 <b>${exists ? 'Atualização' : 'Novo extra'}</b>\n\n<b>• Palavra:</b> #${esc(saved.keyword)}\n<b>• Mídia:</b> ${media?.type ?? 'texto'}\n<b>• Adm:</b> ${mentionUser(toUser(ctx.from!))}\n<b>• Data:</b> ${formatDateTime(new Date())}`);
      await replyHtml(ctx, `✅ Extra <b>#${esc(saved.keyword)}</b> ${exists ? 'atualizado' : 'salvo'}!`);
    },
    extradel: async (ctx, { args }) => {
      const keyword = args.split(/\s+/)[0].replace(/^#/, '').toLowerCase();
      if (!keyword) return replyHtml(ctx, '❌ Use: <code>/extradel #palavra</code>');
      await runtime.deleteExtra(keyword);
      await replyHtml(ctx, `✅ Extra <b>#${esc(keyword)}</b> apagado.`);
    },
    extralist: async (ctx) => {
      const extras = await runtime.extras();
      await replyHtml(ctx, extras.length
        ? `#️⃣ <b>Extras disponíveis</b> (${extras.length})\n\n${extras.map((item) => `#${esc(item.keyword)}`).join(', ').slice(0, 3900)}` : '📭 Nenhum extra cadastrado.');
    },
  };
}
