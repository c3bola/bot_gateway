import { Telegram } from 'telegraf';
import { apiAssetUrl, isApiAsset } from '../../core/api/client';
import { replyParameters } from '../../core/telegram/replies';
import { sendEphemeral } from '../../core/telegram/ephemeral';
import { callTelegram, withRetry } from '../../core/telegram/message';
import { MediaKind, ParseMode, ReplyMarkup } from './api.types';

export type Upload = string | { source: Buffer; filename: string };

export interface Outgoing {
  type: 'text' | MediaKind | 'widget' | 'game';
  /** Nome curto de um `game`, que não leva texto nem arquivo. */
  game?: string;
  text?: string;
  /** Código e altura de um `widget`; o `text` é a legenda. */
  html?: string;
  height?: number;
  file?: Upload;
  parseMode?: ParseMode;
  markup?: ReplyMarkup;
}
export interface Target {
  chatId: number;
  threadId?: number;
  replyTo?: number;
  /** Mensagem visível só para esta pessoa no grupo. */
  receiverUserId?: number;
  /** Botão que gerou a mensagem, quando ela é visível só para quem tocou. */
  callbackQueryId?: string;
}
/** `ephemeral_message_id` só existe nas mensagens visíveis para uma pessoa. */
export interface SentMessage { message_id: number; ephemeral_message_id?: number; photo?: { file_id: string }[] }

const METHODS: Record<Outgoing['type'], string> = {
  text: 'sendMessage', photo: 'sendPhoto', video: 'sendVideo', animation: 'sendAnimation', document: 'sendDocument', widget: 'sendWidget', game: 'sendGame',
};
const TEXT_LIMIT = 4096;
const CAPTION_LIMIT = 1024;

/** Arquivo do Telegram, endereço público ou, se for da API, o conteúdo baixado por aqui. */
export async function resolveFile(source: { fileId?: string; fileUrl?: string; fileName?: string }): Promise<Upload | undefined> {
  if (source.fileId) return source.fileId;
  if (!source.fileUrl) return undefined;
  const url = apiAssetUrl(source.fileUrl);
  if (!isApiAsset(source.fileUrl)) return url;
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`A API respondeu ${response.status} ao baixar ${new URL(url).pathname}.`);
  return { source: Buffer.from(await response.arrayBuffer()), filename: source.fileName ?? new URL(url).pathname.split('/').at(-1)! };
}

/** O limite conta só o que se lê: cortar o HTML no meio de uma etiqueta faria o Telegram recusar a mensagem. */
function fit(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const visible = text.replace(/<[^>]*>/g, '');
  return visible.replace(/&(?:lt|gt|amp|quot|#\d+);/g, '.').length <= limit ? text : visible.slice(0, limit).replace(/&[^;\s]*$/, '');
}

export function contentFields({ type, game, text, html, height, file, parseMode, markup }: Outgoing): Record<string, unknown> {
  if (type === 'game') return { game_short_name: game, reply_markup: markup };
  const body = type === 'text'
    ? { text: fit(text || ' ', TEXT_LIMIT), link_preview_options: { is_disabled: true } }
    : { ...(type === 'widget' ? { html, height } : { [type]: file }), caption: text && fit(text, CAPTION_LIMIT) };
  return { ...body, parse_mode: parseMode ?? 'HTML', reply_markup: markup };
}

/** Envia ao chat ou só para uma pessoa dele. */
export async function send(telegram: Telegram, target: Target, content: Outgoing): Promise<SentMessage> {
  const isUpload = typeof content.file === 'object';
  const payload = {
    chat_id: target.chatId,
    message_thread_id: target.threadId,
    reply_parameters: target.replyTo ? replyParameters(target.replyTo, isUpload) : undefined,
    ...contentFields(content),
  };
  const post = (fields: object) => withRetry(() => callTelegram<SentMessage>(telegram, METHODS[content.type], fields));
  return target.receiverUserId ? sendEphemeral(payload, { userId: target.receiverUserId, callbackQueryId: target.callbackQueryId }, post) : post(payload);
}

export interface MessageRef { chatId: number; messageId: number; ephemeralId?: number; userId?: number }

const refFields = (ref: MessageRef) => ref.ephemeralId
  ? { chat_id: ref.chatId, receiver_user_id: ref.userId, ephemeral_message_id: ref.ephemeralId }
  : { chat_id: ref.chatId, message_id: ref.messageId };

/** `what`: MessageText, MessageMedia ou MessageReplyMarkup. */
export function edit(telegram: Telegram, ref: MessageRef, what: string, fields: object): Promise<unknown> {
  return withRetry(() => callTelegram(telegram, ref.ephemeralId ? `editEphemeral${what}` : `edit${what}`, { ...refFields(ref), ...fields }));
}

/** A mensagem pode já ter sido apagada; isso não interrompe o fluxo. */
export async function remove(telegram: Telegram, ref: MessageRef): Promise<void> {
  await callTelegram(telegram, ref.ephemeralId ? 'deleteEphemeralMessage' : 'deleteMessage', refFields(ref)).catch(() => undefined);
}
