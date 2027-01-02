import { Context, TelegramError } from 'telegraf';
import type { Sticker } from 'telegraf/types';
import { BotRuntime } from '../../core/api/runtime';
import { CustomEmojiPack } from '../../core/api/types';
import { CommandHandler } from '../../core/telegram/commands';
import { esc } from '../../core/telegram/html';
import { IncomingMessage, repliedMessage, replyHtml, withRetry } from '../../core/telegram/message';
import { customEmoji } from '../../core/telegram/templates';

const USAGE = '❌ <b>Como registrar emojis premium</b>\n\n<code>/registraemoji</code> + o emoji: registra o pacote inteiro dele.\n<code>/registraemoji</code> + o emoji + um nome: também dá o nome a esse emoji.\n\n'
  + 'Também vale responder com o comando a uma mensagem que tenha o emoji. Só quem tem Telegram Premium consegue enviar um: emojis comuns não têm código.';
const MAX_NAME = 100;
/** Downloads ao mesmo tempo: um pacote tem até 200 emojis. */
const PARALLEL = 5;

/** Códigos dos emojis premium de uma mensagem, sem repetir, na ordem. */
export const emojiIds = (message?: IncomingMessage): string[] => [...new Set((message?.entities ?? message?.caption_entities ?? [])
  .flatMap((entity) => entity.type === 'custom_emoji' ? [entity.custom_emoji_id] : []))];

/** O que a pessoa escreveu além do comando e dos emojis. */
export function emojiName(message: IncomingMessage): string {
  let text = message.text ?? '';
  // De trás para a frente, para as posições seguintes continuarem valendo.
  for (const { type, offset, length } of [...message.entities ?? []].sort((a, b) => b.offset - a.offset)) if (type === 'custom_emoji') text = `${text.slice(0, offset)} ${text.slice(offset + length)}`;
  return text.replace(/^\/\S+/, '').replace(/\s+/g, ' ').trim();
}

const formatOf = (sticker: Sticker) => sticker.is_video ? 'video' as const : sticker.is_animated ? 'animated' as const : 'static' as const;

/** Os emojis do pacote; sem acesso a ele, só os que foram enviados. */
async function readPack(ctx: Context, setName: string | null, sent: Sticker[]): Promise<{ title: string | null; stickers: Sticker[]; isWhole: boolean }> {
  if (!setName) return { title: null, stickers: sent, isWhole: false };
  try {
    const { title, stickers } = await withRetry(() => ctx.telegram.getStickerSet(setName));
    return { title, stickers, isWhole: true };
  } catch (error) {
    if (!(error instanceof TelegramError && error.code === 400)) throw error;
    return { title: null, stickers: sent, isWhole: false };
  }
}

/** Imagem parada de cada emoji, para o painel. O que falhar é buscado de novo quando o pacote for registrado outra vez. */
async function sendImages(ctx: Context, runtime: BotRuntime, stickers: Sticker[]): Promise<void> {
  const queue = [...stickers];
  let failed = 0;
  let reason: unknown;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let sticker = queue.shift(); sticker; sticker = queue.shift()) {
      // O arquivo de um emoji animado não é imagem: serve a miniatura.
      const fileId = formatOf(sticker) === 'static' ? sticker.file_id : sticker.thumbnail?.file_id;
      if (!fileId) continue;
      try {
        const link = await withRetry(() => ctx.telegram.getFileLink(fileId));
        const response = await fetch(link, { signal: AbortSignal.timeout(20_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        await runtime.saveEmojiImage(sticker.custom_emoji_id!, Buffer.from(await response.arrayBuffer()));
      } catch (error) {
        failed++;
        reason = error;
      }
    }
  }));
  if (failed) console.warn(`[Emojis] ${failed} de ${stickers.length} imagens não foram guardadas. Última falha:`, reason instanceof Error ? reason.message : reason);
}

export function emojiCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    registraemoji: async (ctx, { message }) => {
      const own = emojiIds(message);
      const ids = own.length ? own : emojiIds(repliedMessage(message));
      if (!ids.length) return replyHtml(ctx, USAGE);
      const name = emojiName(message);
      if (name && ids.length > 1) return replyHtml(ctx, '❌ Para dar um nome, envie um emoji de cada vez.');
      if (name.length > MAX_NAME) return replyHtml(ctx, `❌ O nome pode ter no máximo ${MAX_NAME} caracteres.`);

      const sent = await withRetry(() => ctx.telegram.getCustomEmojiStickers(ids));
      if (!sent.length) return replyHtml(ctx, '❌ O Telegram não encontrou este emoji. O pacote pode ter sido apagado.');
      const packs = new Map<string | null, Sticker[]>();
      for (const sticker of sent) packs.set(sticker.set_name ?? null, [...packs.get(sticker.set_name ?? null) ?? [], sticker]);

      const lines: string[] = [];
      const images: Sticker[] = [];
      for (const [setName, chosen] of packs) {
        const { title, stickers, isWhole } = await readPack(ctx, setName, chosen);
        const items: CustomEmojiPack['items'] = stickers.flatMap((sticker) => sticker.custom_emoji_id ? [{
          id: sticker.custom_emoji_id, emoji: sticker.emoji || '⭐', format: formatOf(sticker), ...(name && sticker.custom_emoji_id === ids[0] ? { title: name } : {}) }] : []);
        if (!items.length) continue;
        const { created, total, withoutImage } = await runtime.saveEmojis({ setName, setTitle: title, items });
        const missing = new Set(withoutImage);
        images.push(...stickers.filter((sticker) => missing.has(sticker.custom_emoji_id ?? '')));
        lines.push(`📦 <b>${esc(title ?? 'Emoji avulso')}</b>: ${total} ${total === 1 ? 'emoji' : 'emojis'}, ${created} ${created === 1 ? 'novo' : 'novos'}${isWhole ? '' : '\n<i>O Telegram não mostrou o pacote: só o que você enviou foi registrado.</i>'}`);
      }
      // As imagens são só para o painel: a resposta não espera por elas.
      void sendImages(ctx, runtime, images).catch((error: unknown) => console.warn('[Emojis] As imagens não foram guardadas.', error));

      const codes = sent.slice(0, 5).map((sticker) => {
        const code = customEmoji(sticker.custom_emoji_id!, sticker.emoji || '⭐');
        return `${code} <code>${esc(code)}</code>`;
      });
      await replyHtml(ctx, `✅ <b>Emojis registrados!</b>\n\n${lines.join('\n')}${name ? `\n🏷️ <b>Nome:</b> ${esc(name)}` : ''}\n\n<b>Código</b> (toque para copiar):\n${codes.join('\n')}\n\nTodos estão no painel, em Ferramentas &gt; Emojis premium.`);
    },
  };
}
