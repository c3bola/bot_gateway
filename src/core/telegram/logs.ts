import { Telegram, Telegraf } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import { config } from '../../config/env';
import { BotRuntime } from '../api/runtime';
import { BotEvent } from '../api/types';
import { once } from '../cache';
import { esc } from './html';
import { isNotModified, sendExtra, withRetry } from './message';

/** Publica os erros de todos os bots, quando configurado: um bot com problema pode não conseguir avisar. */
const loggerTelegram = config.LOGGER_BOT_TOKEN ? new Telegram(config.LOGGER_BOT_TOKEN, { apiRoot: config.TELEGRAM_API_ROOT }) : null;

export interface SentLog { chatId: number; messageId: number }
/** O que se sabe sobre o acontecimento, para o histórico do painel. */
export type LogEvent = Pick<BotEvent, 'outcome' | 'chatId' | 'actorId' | 'targetId' | 'reference'> & {
  summary?: string;
  /** Texto definitivo, quando ele leva o ID da própria mensagem. */
  finalText?: (messageId: number) => string;
};
type Delivery = Pick<BotEvent, 'delivery' | 'destinationChatId' | 'destinationThreadId' | 'destinationMessageId' | 'deliveryError' | 'messageHtml' | 'messageMarkup'>;

/** Mensagens originais e rastros de erro ficam em <pre> e não entram no histórico. */
const stripTags = (html: string): string => html.replace(/<pre>[\s\S]*?<\/pre>/g, '').replace(/<[^>]+>/g, '');

/**
 * Publica no tópico do tipo de log (`log:<tipo>`) ou no canal `log` e guarda o evento com o resultado da entrega.
 * Sem canal configurado nada é enviado, mas o evento continua visível no painel.
 */
export async function sendLog(
  telegram: Telegram, runtime: BotRuntime, kind: string, html: string, markup?: InlineKeyboardMarkup, event: LogEvent = {},
): Promise<SentLog | null> {
  const { summary, finalText, ...details } = event;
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
    let messageHtml = html;
    if (finalText) {
      const complete = finalText(sent.message_id);
      await telegram.editMessageText(channel.chatId, sent.message_id, undefined, complete, { ...sendExtra({}), reply_markup: markup }).then(() => { messageHtml = complete; }, () => undefined);
    }
    // Erros podem ser publicados por outro bot e não são editados pelo painel.
    await record({
      delivery: 'delivered', ...destination, destinationMessageId: sent.message_id,
      ...(kind === 'erro' ? {} : { messageHtml, messageMarkup: markup ?? null }) });
    return { chatId: channel.chatId, messageId: sent.message_id };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`[Log] Falha ao publicar log "${kind}" de ${runtime.botId}:`, reason);
    await record({ delivery: 'failed', ...destination, deliveryError: reason.slice(0, 300) });
    return null;
  }
}

export interface LogEdit { chatId: number; messageId: number; html: string; markup?: InlineKeyboardMarkup | null }

/** Correção escrita pela equipe no painel. Os botões da mensagem continuam. */
export async function editLog(telegram: Telegram, { chatId, messageId, html, markup }: LogEdit): Promise<void> {
  await withRetry(() => telegram.editMessageText(chatId, messageId, undefined, html, { ...sendExtra({}), reply_markup: markup ?? undefined })).catch((error) => {
    if (isNotModified(error)) return;
    const reason = error instanceof Error ? error.message : String(error);
    throw Object.assign(new Error(/can't parse entities/i.test(reason)
      ? 'O Telegram não aceitou a formatação do texto. Confira se todas as tags foram fechadas.' : `O Telegram recusou a edição: ${reason}`), { statusCode: 502 });
  });
}

/** Bots que publicam logs próprios. Dos outros só saem erros, e quem publica erros é o bot registrador, quando há um. */
const WITH_OWN_LOGS = ['guardaoi', 'sorteio'];

/** O motivo do Telegram em palavras de quem configura o destino. */
function whyRefused(error: unknown, sender: string): string {
  const reason = error instanceof Error ? error.message : String(error);
  if (/chat not found|bot is not a member|bot was kicked|CHAT_ID_INVALID/i.test(reason)) return `${sender} não está nesse grupo ou canal, ou o ID está errado. Adicione-o e teste de novo.`;
  if (/upgraded to a supergroup/i.test(reason)) return 'O grupo virou supergrupo e mudou de ID. Informe o ID novo em Configurar destinos.';
  if (/thread not found|TOPIC_(DELETED|CLOSED)/i.test(reason)) return 'O tópico não existe mais ou está fechado. Confira o ID do tópico em Configurar destinos.';
  if (/not enough rights|need administrator rights|CHAT_WRITE_FORBIDDEN|have no rights/i.test(reason)) return `${sender} está lá, mas sem permissão para enviar mensagens. Em canais, ele precisa ser administrador.`;
  return `O Telegram recusou o envio: ${reason}`;
}

/** Teste pedido no painel: usa o mesmo destino e o mesmo bot que publicariam o log de verdade. */
export async function testLog(own: Telegram, runtime: BotRuntime, purpose: string, kind: string): Promise<SentLog> {
  const byLogger = loggerTelegram && (['log:erro', 'log:deploy'].includes(purpose) || (purpose === 'log' && !WITH_OWN_LOGS.includes(kind)));
  const telegram = byLogger ? loggerTelegram : own;
  await runtime.forget('channels');
  const channel = await runtime.channel(...(purpose.startsWith('log') ? [purpose, 'log'] : [purpose]));
  if (!channel) throw Object.assign(new Error('Nenhum destino configurado para este assunto.'), { statusCode: 409 });
  try {
    const sent = await withRetry(() => telegram.sendMessage(channel.chatId,
      `🧪 <b>Teste de log</b>\n\nAssunto: <code>${esc(purpose)}</code>\nSe você vê esta mensagem, o destino está certo.`,
      sendExtra({ threadId: channel.threadId ?? undefined })));
    return { chatId: channel.chatId, messageId: sent.message_id };
  } catch (error) {
    const sender = byLogger ? 'O bot registrador (LOGGER_BOT_TOKEN), que publica os erros e os deploys,' : 'O bot';
    throw Object.assign(new Error(whyRefused(error, sender)), { statusCode: 502 });
  }
}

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
