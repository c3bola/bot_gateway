import type { Context, Telegram } from 'telegraf';
import { TelegramError } from 'telegraf';
import type { Chat, InlineKeyboardButton, InlineKeyboardMarkup, Message, User } from 'telegraf/types';
import { MediaType, TelegramChat, TelegramUser } from '../api/types';
import { editEphemeralText, ephemeralIdOf } from './ephemeral';

/** Mensagem recebida com os campos opcionais que os bots consultam, sem depender do tipo exato. */
export type IncomingMessage = Message.CommonMessage & {
  text?: string; caption?: string; entities?: Message.TextMessage['entities']; caption_entities?: Message.TextMessage['entities'];
  photo?: { file_id: string; file_unique_id: string }[]; reply_to_message?: IncomingMessage;
  is_topic_message?: boolean; forward_origin?: { type: string; sender_user?: User };
  new_chat_members?: User[]; community_chat_joined?: unknown; left_chat_member?: User;
} & Partial<Record<Exclude<MediaType, 'photo'>, { file_id: string; file_unique_id: string }>>;

export const messageOf = (ctx: Context): IncomingMessage | undefined => ctx.message as IncomingMessage | undefined;

/** Em fóruns, toda mensagem "responde" à criação do tópico; isso não conta como resposta. */
export const repliedMessage = (message: IncomingMessage): IncomingMessage | undefined =>
  message.reply_to_message && !('forum_topic_created' in message.reply_to_message) ? message.reply_to_message : undefined;

export const toUser = (user: User): TelegramUser => ({ id: user.id, firstName: user.first_name, lastName: user.last_name, username: user.username });

/** Conversa privada não é comunidade: devolve `undefined`. */
export function toChat(chat: Chat): TelegramChat | undefined {
  if (chat.type === 'private') return undefined;
  return { id: chat.id, type: chat.type, title: chat.title, username: 'username' in chat ? chat.username : undefined, isForum: 'is_forum' in chat ? Boolean(chat.is_forum) : undefined };
}

/** Grupo da conversa, ou `undefined` no privado. */
export const groupIdOf = (ctx: Context): number | undefined => ctx.chat && ctx.chat.type !== 'private' ? ctx.chat.id : undefined;

export const threadOf = (message?: { is_topic_message?: boolean; message_thread_id?: number }): number | undefined => message?.is_topic_message ? message.message_thread_id : undefined;

const MEDIA_TYPES: MediaType[] = ['photo', 'animation', 'video', 'sticker', 'document', 'audio', 'voice'];

/** Mídia principal da mensagem. GIFs também chegam como documento, por isso a ordem importa. */
export function mediaOf(message?: IncomingMessage): { type: MediaType; fileId: string; uniqueId: string } | null {
  for (const type of MEDIA_TYPES) {
    const media = type === 'photo' ? message?.photo?.at(-1) : message?.[type];
    if (media) return { type, fileId: media.file_id, uniqueId: media.file_unique_id };
  }
  return null;
}

/** Métodos e campos da Bot API que a versão atual dos tipos do Telegraf ainda não conhece. */
export const callTelegram = <T = unknown>(telegram: Telegram, method: string, payload: object): Promise<T> =>
  (telegram.callApi as unknown as (method: string, payload: object) => Promise<T>).call(telegram, method, payload);

/** `isAddressed`: a pessoa escreveu o @ deste bot, exigido nos comandos que outro bot do grupo também tem. */
export interface ParsedCommand { name: string; args: string; isAddressed: boolean }

/** Separa `/comando@bot argumentos`. Comandos endereçados a outro bot são ignorados. */
export function parseCommand(text: string | undefined, botUsername: string): ParsedCommand | null {
  const match = /^\/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(text ?? '');
  if (!match || (match[2] && match[2].toLowerCase() !== botUsername.toLowerCase())) return null;
  return { name: match[1].toLowerCase(), args: match[3]?.trim() ?? '', isAddressed: Boolean(match[2]) };
}

export const keyboard = (rows: InlineKeyboardButton[][]): InlineKeyboardMarkup => ({ inline_keyboard: rows });
export const button = (text: string, data: string): InlineKeyboardButton => ({ text, callback_data: data });

export interface SendOptions { replyTo?: number; threadId?: number; markup?: InlineKeyboardMarkup; silent?: boolean }

export const sendExtra = ({ replyTo, threadId, markup, silent }: SendOptions) => ({
  parse_mode: 'HTML' as const,
  link_preview_options: { is_disabled: true },
  ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
  ...(threadId ? { message_thread_id: threadId } : {}),
  ...(markup ? { reply_markup: markup } : {}),
  ...(silent ? { disable_notification: true } : {}),
});

/** Responde em HTML à mensagem que originou o update. */
export function replyHtml(ctx: Context, html: string, markup?: InlineKeyboardMarkup): Promise<Message.TextMessage> {
  const message = messageOf(ctx);
  return ctx.telegram.sendMessage(ctx.chat!.id, html, sendExtra({ replyTo: message?.message_id, threadId: threadOf(message), markup }));
}

/**
 * Resultado de um comando que interessa a todos no grupo. Sem apontar para o comando aqui, `replyOnlyToSender` não o esconde;
 * `replyToCommand` cuida de prendê-lo à mensagem.
 */
export const announceHtml = (ctx: Context, html: string): Promise<Message.TextMessage> =>
  ctx.telegram.sendMessage(ctx.chat!.id, html, sendExtra({ threadId: threadOf(messageOf(ctx)) }));

/**
 * Onde a pessoa vai digitar ou enviar um dado dela. A resposta do bot pode ser só para ela, mas o que ela escreve num grupo todos veem:
 * o comando funciona no grupo e esta parte continua no privado, pelo `/start <etapa>`.
 */
export const privateLink = (ctx: Context, step?: string): string => `https://t.me/${ctx.me}${step ? `?start=${step}` : ''}`;
export const isPrivateChat = (ctx: Context): boolean => ctx.chat?.type === 'private';

/** Edita a mensagem do botão. Tocar duas vezes no mesmo botão não é erro. */
export async function editHtml(ctx: Context, html: string, markup?: InlineKeyboardMarkup): Promise<void> {
  const extra = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true }, reply_markup: markup };
  const ephemeralId = ephemeralIdOf(ctx);
  // Um comando com imagem no painel responde com foto: aí o texto é a legenda.
  const isPhoto = Boolean((ctx.callbackQuery?.message as IncomingMessage | undefined)?.photo);
  await (ephemeralId ? editEphemeralText(ctx, ephemeralId, html, extra, isPhoto) : isPhoto ? ctx.editMessageCaption(html, extra) : ctx.editMessageText(html, extra)).catch((error: unknown) => {
    if (!isNotModified(error)) throw error;
  });
}

/** O Telegram só aceita a resposta de um botão por alguns segundos. */
export const isExpiredQuery = (error: unknown): boolean => error instanceof TelegramError && /query is too old|query ID is invalid/i.test(error.description);
export const isNotModified = (error: unknown): boolean => error instanceof TelegramError && /message is not modified/i.test(error.description);
/** Recusa definitiva (bot removido, chat inexistente): repetir não adianta. */
export const isPermanent = (error: unknown): boolean => error instanceof TelegramError && (error.code === 400 || error.code === 403);

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Repete uma vez quando o Telegram pede para esperar. */
export async function withRetry<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const wait = error instanceof TelegramError && error.code === 429 ? error.parameters?.retry_after ?? 1 : 0;
    if (!wait || wait > 60) throw error;
    await sleep(wait * 1000 + 100);
    return operation();
  }
}

/** Apaga sem reclamar: a mensagem pode já ter sido removida por alguém. */
export async function deleteQuietly(telegram: Telegram, chatId: number, messageId?: number | null): Promise<void> {
  if (messageId) await telegram.deleteMessage(chatId, messageId).catch(() => undefined);
}

/** Envio privado. Falso quando a pessoa nunca falou com o bot ou o bloqueou. */
export function sendPrivate(telegram: Telegram, userId: number, html: string, markup?: InlineKeyboardMarkup): Promise<boolean> {
  return withRetry(() => telegram.sendMessage(userId, html, sendExtra({ markup }))).then(() => true, () => false);
}

export interface PersonMessage {
  link?: { text: string; url: string };
  /** Botões acima do link, com a cor que a API escolheu. */
  buttons?: InlineKeyboardButton[][];
  photo?: string | { source: Buffer; filename?: string };
}
/** `fileId`: a foto enviada, para a API reaproveitar. */
export interface PersonDelivery { sent: boolean; fileId?: string; permanent?: boolean; retryAfter?: number; error?: string }

/** Aviso privado com o motivo da recusa. Sem espera aqui: quem pediu decide quando repetir. */
export async function messagePerson(telegram: Telegram, userId: number, html: string, { link, buttons = [], photo }: PersonMessage = {}): Promise<PersonDelivery> {
  const rows = [...buttons, ...(link ? [[link]] : [])];
  const extra = sendExtra({ markup: rows.length ? keyboard(rows) : undefined });
  try {
    if (photo) {
      try {
        const sent = await telegram.sendPhoto(userId, photo, { caption: html, parse_mode: extra.parse_mode, reply_markup: extra.reply_markup });
        return { sent: true, fileId: sent.photo.at(-1)?.file_id };
      } catch (error) {
        // Uma foto recusada não pode calar o aviso: ele sai só com o texto.
        if (!(error instanceof TelegramError && error.code === 400)) throw error;
      }
    }
    await telegram.sendMessage(userId, html, extra);
    return { sent: true };
  } catch (error) {
    if (!(error instanceof TelegramError)) return { sent: false, error: 'Falha de comunicação com o Telegram.' };
    return { sent: false, permanent: isPermanent(error), error: error.description, ...(error.code === 429 ? { retryAfter: error.parameters?.retry_after ?? 1 } : {}) };
  }
}
