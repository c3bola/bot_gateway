import { Telegraf, Telegram, TelegramError } from 'telegraf';
import { BotRuntime } from '../api/runtime';
import { once } from '../cache';
import type { RunningBot } from '../running';
import { withRetry } from './message';
import { isInChat, isRemoved } from './presence';

export interface LeaveResult { botId: string; status: 'left' | 'absent' | 'failed'; error: string | null }

/** Sai de um chat bloqueado sem responder a nada dele. Vem antes de todos os comandos. */
export function registerBlockedChats(bot: Telegraf, runtime: BotRuntime): void {
  bot.use(async (ctx, next) => {
    if (!ctx.chat || ctx.chat.type === 'private') return next();
    // A saída precisa seguir adiante para a API saber que o bot não está mais lá.
    const member = ctx.myChatMember?.new_chat_member;
    if ((member && !isInChat(member)) || !await runtime.isBlocked(ctx.chat.id)) return next();
    // Um grupo movimentado manda várias mensagens antes de a saída valer.
    if (!await once(`leave:${runtime.botId}:${ctx.chat.id}`, 60)) return;
    const { status, error } = await leaveChat(ctx.telegram, runtime.botId, ctx.chat.id);
    console.log(`[Bloqueio] ${runtime.botId} em ${ctx.chat.id}: ${error ?? status}`);
  });
}

async function leaveChat(telegram: Telegram, botId: string, chatId: number): Promise<LeaveResult> {
  try {
    const member = await withRetry(() => telegram.getChatMember(chatId, Number(telegram.token.split(':')[0])));
    if (!isInChat(member)) return { botId, status: 'absent', error: null };
    await withRetry(() => telegram.leaveChat(chatId));
    return { botId, status: 'left', error: null };
  } catch (error) {
    // Quem nunca entrou no chat recebe "chat not found".
    if (isRemoved(error) || (error instanceof TelegramError && /chat not found/i.test(error.description))) return { botId, status: 'absent', error: null };
    return { botId, status: 'failed', error: (error instanceof TelegramError ? error.description : 'Falha ao falar com o Telegram.').slice(0, 300) };
  }
}

/** Tira do chat todos os bots carregados, inclusive os que estão fora do ar no painel. */
export async function leaveEverywhere(bots: RunningBot[], chatId: number): Promise<LeaveResult[]> {
  await Promise.all(bots.map(({ runtime }) => runtime.forget('blocked', 'communities')));
  return Promise.all(bots.map(({ id, telegraf }) => leaveChat(telegraf.telegram, id, chatId)));
}
