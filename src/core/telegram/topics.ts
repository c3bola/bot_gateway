import { Telegraf, Telegram, TelegramError } from 'telegraf';
import type { Message } from 'telegraf/types';
import { BotRuntime } from '../api/runtime';
import { messageOf, withRetry } from './message';

/** O que já foi contado à API, para uma conversa movimentada não repetir o mesmo tópico a cada mensagem. */
const told = new Map<string, string>();
const LIMIT = 5000;

interface Seen { name: string; isClosed?: boolean; isOriginal?: boolean }

/** Nome e situação do tópico que esta mensagem revela. Toda mensagem comum de um tópico aponta para a que o criou. */
export function topicIn(message: Message): Seen | null {
  const origin = 'reply_to_message' in message ? message.reply_to_message : undefined;
  const created = origin && 'forum_topic_created' in origin ? origin.forum_topic_created.name : null;
  if ('forum_topic_created' in message) return { name: message.forum_topic_created.name, isClosed: false };
  if ('forum_topic_edited' in message) return message.forum_topic_edited.name ? { name: message.forum_topic_edited.name } : null;
  if (!created) return null;
  if ('forum_topic_closed' in message) return { name: created, isClosed: true, isOriginal: true };
  if ('forum_topic_reopened' in message) return { name: created, isClosed: false, isOriginal: true };
  return { name: created, isOriginal: true };
}

/** Guarda os tópicos que passam pelo bot: o Telegram não os lista, e o painel precisa deles para escolher um destino. */
export function registerTopics(bot: Telegraf, runtime: BotRuntime): void {
  bot.use(async (ctx, next) => {
    const message = messageOf(ctx);
    const threadId = message && 'message_thread_id' in message ? message.message_thread_id : undefined;
    const seen = message && threadId ? topicIn(message as Message) : null;
    if (seen && threadId) {
      const key = `${message!.chat.id}:${threadId}${seen.isOriginal && seen.isClosed === undefined ? ':nome' : ''}`;
      const value = `${seen.name}:${seen.isClosed}`;
      if (told.get(key) !== value) {
        if (told.size >= LIMIT) told.clear();
        told.set(key, value);
        runtime.seenTopic({ chatId: message!.chat.id, threadId, ...seen }).catch((error) => {
          told.delete(key);
          console.warn(`[Tópicos] ${runtime.botId}:`, error instanceof Error ? error.message : error);
        });
      }
    }
    return next();
  });
}

/** Cria o tópico pedido no painel. */
export async function createTopic(telegram: Telegram, chatId: number, name: string): Promise<{ threadId: number }> {
  try {
    return { threadId: (await withRetry(() => telegram.createForumTopic(chatId, name))).message_thread_id };
  } catch (error) {
    const reason = error instanceof TelegramError ? error.description : 'Falha ao falar com o Telegram.';
    const message = /not enough rights|CHAT_ADMIN_REQUIRED|administrator/i.test(reason) ? 'O bot precisa ser administrador do grupo, com a permissão de gerenciar tópicos.'
      : /not a forum/i.test(reason) ? 'Este grupo não tem tópicos ligados.' : /chat not found|kicked|not a member/i.test(reason) ? 'O bot não está nesse grupo.' : `O Telegram recusou: ${reason}`;
    throw Object.assign(new Error(message), { statusCode: 502 });
  }
}
