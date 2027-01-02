import { Telegram, TelegramError } from 'telegraf';
import type { InlineKeyboardButton, InputFile, MessageEntity } from 'telegraf/types';
import { MediaType } from '../api/types';
import { esc } from './html';
import { isUpload, replyParameters } from './replies';
import { IncomingMessage, keyboard, SendOptions, sendExtra, withRetry } from './message';

const TAGS: Partial<Record<MessageEntity['type'], string>> = {
  bold: 'b', italic: 'i', underline: 'u', strikethrough: 's', spoiler: 'tg-spoiler', code: 'code', pre: 'pre', blockquote: 'blockquote',
};

/** Emoji premium no HTML dos bots. Onde ele não puder aparecer, o Telegram mostra o comum que vai dentro. */
export const customEmoji = (id: string, emoji: string): string => `<tg-emoji emoji-id="${esc(id)}">${esc(emoji)}</tg-emoji>`;

/** Converte a formatação do Telegram em HTML, para o texto poder ser guardado e editado no painel. */
export function toHtml(message: IncomingMessage): string {
  const text = message.text ?? message.caption ?? '';
  const entities = message.entities ?? message.caption_entities ?? [];
  // Quem digita as tags à mão espera que elas funcionem.
  const isTyped = /<\/?[a-z]/i.test(text) && !entities.some((entity) => TAGS[entity.type] || entity.type === 'text_link' || entity.type === 'text_mention');
  const opens = new Map<number, string>();
  const closes = new Map<number, string>();
  for (const entity of entities) {
    const tag = TAGS[entity.type];
    const href = entity.type === 'text_link' ? entity.url : entity.type === 'text_mention' ? `tg://user?id=${entity.user.id}` : null;
    const emojiId = entity.type === 'custom_emoji' ? entity.custom_emoji_id : null;
    if (!tag && !href && !emojiId) continue;
    const end = entity.offset + entity.length;
    opens.set(entity.offset, (opens.get(entity.offset) ?? '') + (href ? `<a href="${esc(href)}">` : emojiId ? `<tg-emoji emoji-id="${esc(emojiId)}">` : `<${tag}>`));
    closes.set(end, (href ? '</a>' : emojiId ? '</tg-emoji>' : `</${tag}>`) + (closes.get(end) ?? ''));
  }
  let html = '';
  for (let index = 0; index <= text.length; index++) html += (closes.get(index) ?? '') + (opens.get(index) ?? '') + (isTyped ? text[index] ?? '' : esc(text[index] ?? ''));
  return html;
}

/** Troca `{{variavel}}` e transforma `{{button:Texto|url}}` em botões, um por linha. */
export function renderTemplate(template: string, values: Record<string, string | number>): { html: string; buttons: InlineKeyboardButton[][] } {
  const buttons: InlineKeyboardButton[][] = [];
  const html = template
    .replace(/{{button:([^|}]+)\|([^}]+)}}/g, (_, text: string, url: string) => { buttons.push([{ text: text.trim(), url: url.trim() }]); return ''; })
    .replace(/{{%}}/g, () => String(1 + Math.floor(Math.random() * 100)))
    .replace(/{{(\w+)}}/g, (tag, name: string) => name in values ? String(values[name]) : tag)
    .trim();
  return { html, buttons };
}

const MAX_CAPTION = 1024;

export const stripTags = (html: string): string => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

export interface TemplateContent { html: string; buttons?: InlineKeyboardButton[][]; media?: { type: MediaType; fileId: string | InputFile } | null }

/** Envia um texto escrito por administradores. HTML inválido não impede o envio: sai sem formatação. */
export async function sendTemplate(telegram: Telegram, chatId: number, { html, buttons = [], media }: TemplateContent, options: SendOptions = {}): Promise<{ message_id: number }> {
  const post = (text: string, formatted: boolean) => withRetry<{ message_id: number }>(() => {
    const { parse_mode, link_preview_options, ...rest } = sendExtra({ ...options, markup: buttons.length ? keyboard(buttons) : undefined });
    const format = formatted ? { parse_mode } : {};
    if (!media) return telegram.sendMessage(chatId, text, { ...rest, ...format, link_preview_options });
    if (options.replyTo && isUpload(media.fileId)) rest.reply_parameters = replyParameters(options.replyTo, true);
    const extra = { ...rest, ...format, caption: text || undefined };
    switch (media.type) {
      case 'photo': return telegram.sendPhoto(chatId, media.fileId, extra);
      case 'video': return telegram.sendVideo(chatId, media.fileId, extra);
      case 'animation': return telegram.sendAnimation(chatId, media.fileId, extra);
      case 'sticker': return telegram.sendSticker(chatId, media.fileId, rest);
      case 'audio': return telegram.sendAudio(chatId, media.fileId, extra);
      case 'voice': return telegram.sendVoice(chatId, media.fileId, extra);
      default: return telegram.sendDocument(chatId, media.fileId, extra);
    }
  });
  // O limite da legenda conta só o texto visível. Cortar o HTML quebraria uma tag no meio.
  const visible = stripTags(html);
  if (media && visible.length > MAX_CAPTION) return post(visible.slice(0, MAX_CAPTION), false);
  try {
    return await post(html, true);
  } catch (error) {
    if (!(error instanceof TelegramError && /can't parse entities/i.test(error.description))) throw error;
    return post(visible, false);
  }
}
