import { Telegram, Telegraf } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import { config } from '../../config/env';
import { BotRuntime } from '../api/runtime';
import { once } from '../cache';
import { esc } from './html';
import { sendExtra, withRetry } from './message';

export interface SentLog { chatId: number; messageId: number }

/** Publica no tópico do tipo de log (`log:<tipo>`) ou no canal `log`. Sem canal configurado, não faz nada. */
export async function sendLog(
  telegram: Telegram, runtime: BotRuntime, kind: string, html: string, markup?: InlineKeyboardMarkup,
): Promise<SentLog | null> {
  try {
    const channel = await runtime.channel(`log:${kind}`, 'log');
    if (!channel) return null;
    const sent = await withRetry(() => telegram.sendMessage(channel.chatId, html, sendExtra({ threadId: channel.threadId ?? undefined, markup })));
    return { chatId: channel.chatId, messageId: sent.message_id };
  } catch (error) {
    console.error(`[Log] Falha ao publicar log "${kind}" de ${runtime.botId}:`, error instanceof Error ? error.message : error);
    return null;
  }
}

const loggerTelegram = config.LOGGER_BOT_TOKEN ? new Telegram(config.LOGGER_BOT_TOKEN, { apiRoot: config.TELEGRAM_API_ROOT }) : null;

/** Registra o erro no console e no canal de erros. O mesmo erro é publicado no máximo uma vez por minuto. */
export async function reportError(bot: Telegraf, runtime: BotRuntime, error: unknown, context: Record<string, unknown>): Promise<void> {
  console.error(`[Erro - Bot: ${runtime.botId}]`, context, error);
  const { message, stack } = error instanceof Error ? error : new Error(String(error));
  if (!await once(`error:${runtime.botId}:${message.slice(0, 100)}`, 60)) return;
  await sendLog(loggerTelegram ?? bot.telegram, runtime, 'erro',
    `🚨 <b>ERRO NO BOT</b>\n\n<b>Bot:</b> <code>${esc(runtime.botId)}</code>\n<b>Contexto:</b> <code>${esc(JSON.stringify(context).slice(0, 200))}</code>\n`
    + `<b>Mensagem:</b> ${esc(message.slice(0, 500))}\n\n<pre>${esc((stack ?? '').slice(0, 800))}</pre>`);
}
