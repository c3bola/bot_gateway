import { Telegram, Telegraf } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import { config } from '../../config/env';
import { BotRuntime } from '../api/runtime';
import { BotEvent } from '../api/types';
import { once } from '../cache';
import { esc } from './html';
import { sendExtra, withRetry } from './message';

export interface SentLog { chatId: number; messageId: number }
/** O que se sabe sobre o acontecimento, para o histórico do painel. */
export type LogEvent = Pick<BotEvent, 'outcome' | 'chatId' | 'actorId' | 'targetId' | 'reference'> & { summary?: string };
type Delivery = Pick<BotEvent, 'delivery' | 'destinationChatId' | 'destinationThreadId' | 'destinationMessageId' | 'deliveryError'>;

/** Mensagens originais e rastros de erro ficam em <pre> e não entram no histórico. */
const stripTags = (html: string): string => html.replace(/<pre>[\s\S]*?<\/pre>/g, '').replace(/<[^>]+>/g, '');

/**
 * Publica no tópico do tipo de log (`log:<tipo>`) ou no canal `log` e guarda o evento com o resultado da entrega.
 * Sem canal configurado nada é enviado, mas o evento continua visível no painel.
 */
export async function sendLog(
  telegram: Telegram, runtime: BotRuntime, kind: string, html: string, markup?: InlineKeyboardMarkup, event: LogEvent = {},
): Promise<SentLog | null> {
  const { summary, ...details } = event;
  const record = (delivery: Delivery): Promise<void> =>
    runtime.recordEvent({ kind, summary: (summary ?? stripTags(html)).slice(0, 2000) || kind, ...details, ...delivery }).catch((error) => {
      console.error(`[Log] Evento "${kind}" de ${runtime.botId} não foi gravado:`, error instanceof Error ? error.message : error);
    });
  let destination: Pick<Delivery, 'destinationChatId' | 'destinationThreadId'> = {};
  try {
    const channel = await runtime.channel(`log:${kind}`, 'log');
    if (!channel) {
      await record({ delivery: 'no_channel' });
      return null;
    }
    destination = { destinationChatId: channel.chatId, destinationThreadId: channel.threadId };
    const sent = await withRetry(() => telegram.sendMessage(channel.chatId, html, sendExtra({ threadId: channel.threadId ?? undefined, markup })));
    await record({ delivery: 'delivered', ...destination, destinationMessageId: sent.message_id });
    return { chatId: channel.chatId, messageId: sent.message_id };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`[Log] Falha ao publicar log "${kind}" de ${runtime.botId}:`, reason);
    await record({ delivery: 'failed', ...destination, deliveryError: reason.slice(0, 300) });
    return null;
  }
}

/** Teste pedido no painel: usa o mesmo destino que o bot usaria. */
export async function testLog(telegram: Telegram, runtime: BotRuntime, purpose: string): Promise<SentLog> {
  await runtime.forget('channels');
  const channel = await runtime.channel(...(purpose.startsWith('log') ? [purpose, 'log'] : [purpose]));
  if (!channel) throw Object.assign(new Error('Nenhum destino configurado para este assunto.'), { statusCode: 409 });
  try {
    const sent = await withRetry(() => telegram.sendMessage(channel.chatId,
      `🧪 <b>Teste de log</b>\n\nAssunto: <code>${esc(purpose)}</code>\nSe você vê esta mensagem, o destino está certo.`,
      sendExtra({ threadId: channel.threadId ?? undefined })));
    return { chatId: channel.chatId, messageId: sent.message_id };
  } catch (error) {
    throw Object.assign(new Error(`O Telegram recusou o envio: ${error instanceof Error ? error.message : error}`), { statusCode: 502 });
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
    + `<b>Mensagem:</b> ${esc(message.slice(0, 500))}\n\n<pre>${esc((stack ?? '').slice(0, 800))}</pre>`,
    undefined, { outcome: 'failed', chatId: typeof context.chatId === 'number' ? context.chatId : null, summary: `Erro no bot: ${message.slice(0, 300)}` });
}
