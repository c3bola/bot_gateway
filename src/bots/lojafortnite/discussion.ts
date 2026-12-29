import { Context, MiddlewareFn, Telegram } from 'telegraf';
import { messageOf } from '../../core/telegram/message';

export interface Comment { chatId: number; messageId: number }

/** A cópia que o Telegram faz da postagem do canal no grupo de discussão costuma chegar em um ou dois segundos. */
const WAIT_MS = 20_000;
const KEEP_MS = 10 * 60_000;

const forwards = new Map<string, Comment & { at: number }>();
const waiting = new Map<string, (comment: Comment) => void>();
const keyOf = (channelId: number, messageId: number) => `${channelId}:${messageId}`;

/** Guarda as cópias automáticas das postagens de canal: responder a uma delas é comentar na postagem. */
export const rememberForwards: MiddlewareFn<Context> = (ctx, next) => {
  const message = messageOf(ctx) as { message_id: number; is_automatic_forward?: boolean; forward_origin?: { type: string; chat?: { id: number }; message_id?: number } } | undefined;
  const origin = message?.forward_origin;
  if (!message?.is_automatic_forward || origin?.type !== 'channel' || !origin.chat || !origin.message_id) return next();
  const now = Date.now();
  for (const [key, { at }] of forwards) if (now - at > KEEP_MS) forwards.delete(key);
  const key = keyOf(origin.chat.id, origin.message_id);
  const comment = { chatId: ctx.chat!.id, messageId: message.message_id };
  forwards.set(key, { ...comment, at: now });
  waiting.get(key)?.(comment);
  return next();
};

/**
 * Onde comentar numa postagem. `group`: não é canal, a resposta vai na própria conversa. Nulo: o canal não tem grupo de discussão,
 * ou o bot não vê as mensagens dele (precisa ser administrador do grupo).
 */
export async function commentPlace(telegram: Telegram, chatId: number, messageId: number, waitMs = WAIT_MS): Promise<Comment | 'group' | null> {
  const chat = await telegram.getChat(chatId);
  if (chat.type !== 'channel') return 'group';
  if (!('linked_chat_id' in chat) || !chat.linked_chat_id) return null;
  const key = keyOf(chatId, messageId);
  const known = forwards.get(key);
  if (known) return known;
  return new Promise((resolve) => {
    const finish = (comment: Comment | null) => {
      clearTimeout(timer);
      waiting.delete(key);
      resolve(comment);
    };
    const timer = setTimeout(() => finish(null), waitMs);
    waiting.set(key, finish);
  });
}
