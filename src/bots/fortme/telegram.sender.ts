import { Telegram } from 'telegraf';
import { apiAssetUrl, isApiAsset } from '../../core/api/client';
import { isPermanent, withRetry } from '../../core/telegram/message';
import { MediaKind, ParseMode, ReplyMarkup } from './api.types';

export type Upload = string | { source: Buffer; filename: string };

export interface Outgoing {
  type: 'text' | MediaKind;
  text?: string;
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
}
/** `ephemeral_message_id` só existe nas mensagens visíveis para uma pessoa. */
export interface SentMessage { message_id: number; ephemeral_message_id?: number; photo?: { file_id: string }[] }

/** Métodos e campos da Bot API que a versão atual dos tipos do Telegraf ainda não conhece. */
export const callTelegram = <T = unknown>(telegram: Telegram, method: string, payload: object): Promise<T> =>
  (telegram.callApi as unknown as (method: string, payload: object) => Promise<T>).call(telegram, method, payload);

const METHODS: Record<Outgoing['type'], string> = {
  text: 'sendMessage', photo: 'sendPhoto', video: 'sendVideo', animation: 'sendAnimation', document: 'sendDocument',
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

export function contentFields({ type, text, file, parseMode, markup }: Outgoing): Record<string, unknown> {
  const body = type === 'text'
    ? { text: (text || ' ').slice(0, TEXT_LIMIT), link_preview_options: { is_disabled: true } }
    : { [type]: file, caption: text?.slice(0, CAPTION_LIMIT) };
  return { ...body, parse_mode: parseMode ?? 'HTML', reply_markup: markup };
}

/** Envia e, se o Telegram não aceitar a versão visível só para a pessoa, repete como mensagem comum. */
export async function send(telegram: Telegram, target: Target, content: Outgoing): Promise<SentMessage> {
  const isUpload = typeof content.file === 'object';
  const reply = target.replyTo ? { message_id: target.replyTo, allow_sending_without_reply: true } : undefined;
  const post = (receiver?: number) => withRetry(() => callTelegram<SentMessage>(telegram, METHODS[content.type], {
    chat_id: target.chatId,
    message_thread_id: target.threadId,
    receiver_user_id: receiver,
    // Em envios com arquivo o Telegraf não serializa este campo.
    reply_parameters: reply && isUpload ? JSON.stringify(reply) : reply,
    ...contentFields(content),
  }));
  if (!target.receiverUserId) return post();
  return post(target.receiverUserId).catch((error) => {
    if (!isPermanent(error)) throw error;
    return post();
  });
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
