import crypto from 'crypto';
import { Context, Telegraf, Telegram, TelegramError } from 'telegraf';
import { ApiError, apiRequest } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { describeError } from '../../core/telegram/commands';
import { callTelegram, isPermanent, toChat, toUser, withRetry } from '../../core/telegram/message';

interface GameQuery { game_short_name?: string; chat_instance: string; inline_message_id?: string; message?: { message_id: number; chat: { id: number } } }
export interface GameScore { userId: number; score: number; force?: boolean; chatId?: number; messageId?: number; inlineMessageId?: string }

/** Os jogos do Telegram: o botão "Jogar" abre a página que a API indica, e o modo inline leva o jogo a qualquer conversa. */
export function registerGames(bot: Telegraf, runtime: BotRuntime): void {
  bot.on('callback_query', async (ctx, next) => {
    const query = ctx.callbackQuery as unknown as GameQuery;
    if (!query.game_short_name) return next();
    try {
      const { url, message } = await apiRequest<{ url: string | null; message: string | null }>('POST', '/bot-games/launch', {
        botId: runtime.botId, gameShortName: query.game_short_name, user: toUser(ctx.from), chat: ctx.chat && toChat(ctx.chat), chatId: query.message?.chat.id, messageId: query.message?.message_id,
        inlineMessageId: query.inline_message_id, chatInstance: query.chat_instance,
      }, crypto.randomUUID());
      await (url ? ctx.answerCbQuery(undefined, { url }) : ctx.answerCbQuery(message?.slice(0, 200), { show_alert: true }));
    } catch (error) {
      await ctx.answerCbQuery(describeError(error).slice(0, 200), { show_alert: true }).catch(() => undefined);
      if (!(error instanceof ApiError && error.isUserFacing)) throw error;
    }
  });

  bot.on('inline_query', async (ctx) => {
    const games = await apiRequest<{ code: string; title: string; shortName: string }[]>('GET', `/bot-games/${encodeURIComponent(runtime.botId)}`);
    const wanted = plain(ctx.inlineQuery.query);
    const found = games.filter(({ title }) => plain(title).includes(wanted));
    // Um texto que não é de nenhum jogo mostra todos, em vez de uma lista vazia.
    await callTelegram(ctx.telegram, 'answerInlineQuery', {
      inline_query_id: ctx.inlineQuery.id, cache_time: 60,
      results: (found.length ? found : games).slice(0, 50).map(({ code, title, shortName }) => ({
        type: 'game', id: code, game_short_name: shortName, reply_markup: { inline_keyboard: [[{ text: '🎮 Jogar', callback_game: {}, style: 'success' }], [{ text: '📤 Desafiar amigos', switch_inline_query: title }]] },
      })),
    });
  });
}

const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();

/**
 * O Telegram atualiza o placar da mensagem e avisa na conversa. Ele só aceita um número maior que o anterior da pessoa, a não ser com `force`.
 * Uma falha passageira vira erro, para a API tentar de novo.
 */
export async function setGameScore(telegram: Telegram, { userId, score, force, chatId, messageId, inlineMessageId }: GameScore): Promise<{ status: 'done' | 'unchanged' | 'refused'; error?: string }> {
  try {
    await withRetry(() => callTelegram(telegram, 'setGameScore', {
      user_id: userId, score, force: force || undefined, ...(inlineMessageId ? { inline_message_id: inlineMessageId } : { chat_id: chatId, message_id: messageId }) }));
    return { status: 'done' };
  } catch (error) {
    if (!isPermanent(error)) throw error;
    const { description } = error as TelegramError;
    return /not[ _]modified/i.test(description) ? { status: 'unchanged' } : { status: 'refused', error: description };
  }
}

type Button = { switch_inline_query?: string };
/** O Telegram recusa a mensagem inteira se um botão pede o modo inline de um bot que não o tem. */
export function withoutInline<T extends { inline_keyboard: Button[][] }>(ctx: Context, markup: T | undefined): T | undefined {
  if (!markup || ctx.botInfo?.supports_inline_queries) return markup;
  return { ...markup, inline_keyboard: markup.inline_keyboard.map((row) => row.filter((item) => item.switch_inline_query === undefined)).filter((row) => row.length) };
}
