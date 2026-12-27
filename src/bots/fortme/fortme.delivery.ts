import { FastifyInstance, FastifyRequest } from 'fastify';
import { Telegram, TelegramError } from 'telegraf';
import { apiRequest } from '../../core/api/client';
import { BotRegistry } from '../../core/BotRegistry';
import { requireGatewaySecret } from '../../core/internalAuth';
import { redisClient } from '../../core/redis';
import { isPermanent } from '../../core/telegram/message';
import { ReplyMarkup } from './api.types';
import { readPending } from './fortme.jobs';
import { edit, MessageRef, remove, send } from './telegram.sender';

/** Corpo enviado pelo image-worker (fnbr-api/image-worker/src/queue.ts). */
interface Delivery {
  jobId: string;
  botId: string;
  chatId: number;
  userId: number;
  commandMessageId: number | null;
  temporaryMessageId: number | null;
  caption: string | null;
  buttons: ReplyMarkup['inline_keyboard'];
  ephemeral: boolean;
  /** Imagem gerada só para obter o file_id; a mensagem não fica no chat. */
  discardMessage: boolean;
  status: 'ready' | 'failed';
}
interface Delivered { fileId?: string; messageId: number }

const SENDING_TTL = 120;
const DELIVERED_TTL = 86_400;
const FAILURE_TEXT = '❌ Não foi possível gerar a imagem. Tente novamente em instantes.';
const localDeliveries = new Map<string, { state: 'sending' | Delivered; expiresAt: number }>();

async function reserveDelivery(key: string): Promise<'reserved' | 'sending' | Delivered> {
  try {
    const reserved = await redisClient.set(key, 'sending', { NX: true, EX: SENDING_TTL });
    if (reserved !== null) return 'reserved';
    const state = await redisClient.get(key);
    if (!state || state === 'sending') return 'sending';
    return JSON.parse(state) as Delivered;
  } catch (error) {
    console.warn(`[FortMe Delivery] Redis indisponível ao reservar ${key}; usando fallback em memória.`, error instanceof Error ? error.message : error);
    const now = Date.now();
    const existing = localDeliveries.get(key);
    if (existing && existing.expiresAt > now) return existing.state;
    if (localDeliveries.size >= 2000) localDeliveries.delete(localDeliveries.keys().next().value!);
    localDeliveries.set(key, { state: 'sending', expiresAt: now + SENDING_TTL * 1000 });
    return 'reserved';
  }
}

async function releaseDelivery(key: string): Promise<void> {
  localDeliveries.delete(key);
  await redisClient.del(key).catch(() => undefined);
}

async function markDelivered(key: string, delivered: Delivered): Promise<void> {
  localDeliveries.set(key, { state: delivered, expiresAt: Date.now() + DELIVERED_TTL * 1000 });
  await redisClient.set(key, JSON.stringify(delivered), { EX: DELIVERED_TTL }).catch(() => undefined);
}

export function registerFortmeDeliveryRoute(fastify: FastifyInstance, bots: BotRegistry): void {
  fastify.post('/internal/fortme/delivery', { onRequest: requireGatewaySecret }, async (request, reply) => {
    const { delivery, file } = await readBody(request);
    if (!delivery?.jobId || !delivery.botId || !delivery.chatId || (delivery.status === 'ready' && !file)) {
      return reply.status(400).send({ message: 'Entrega incompleta.' });
    }
    const telegram = bots.get(delivery.botId)?.telegraf.telegram;
    if (!telegram) return reply.status(503).send({ message: `O bot ${delivery.botId} não está ativo neste gateway.` });

    const pending = await temporaryMessage(delivery);
    if (delivery.status === 'failed') {
      await reportFailure(telegram, delivery, pending);
      return { ok: true };
    }

    const key = `fnbr:fortme-delivery:${delivery.jobId}`;
    const reservation = await reserveDelivery(key);
    let delivered: Delivered;
    if (reservation === 'sending') {
      return reply.status(409).send({ message: 'Esta entrega já está em andamento.' });
    } else if (reservation !== 'reserved') {
      // A imagem já chegou ao chat; falta apenas a API confirmar.
      delivered = reservation;
    } else {
      try {
        delivered = await deliver(telegram, delivery, file!);
      } catch (error) {
        await releaseDelivery(key);
        request.log.error(error, 'Falha na entrega FortMe');
        return reply.status(isPermanent(error) ? 422 : 502).send({ message: error instanceof TelegramError ? error.description : 'Falha ao enviar a imagem ao Telegram.' });
      }
      await markDelivered(key, delivered);
      if (pending) await remove(telegram, pending);
    }

    await apiRequest('POST', `/fortme/internal/jobs/${encodeURIComponent(delivery.jobId)}/delivery-result`, {
      jobId: delivery.jobId, botId: delivery.botId, status: 'delivered', telegramFileId: delivered.fileId, telegramMessageId: delivered.messageId });
    return { ok: true };
  });
}

/** Sucesso chega como multipart (`metadata` + `file`); falha, como JSON. */
async function readBody(request: FastifyRequest): Promise<{ delivery?: Delivery; file?: { source: Buffer; filename: string } }> {
  if (!request.isMultipart()) return { delivery: request.body as Delivery };
  let delivery: Delivery | undefined;
  let file: { source: Buffer; filename: string } | undefined;
  for await (const part of request.parts()) {
    if (part.type === 'file') file = { source: await part.toBuffer(), filename: part.filename || 'imagem.png' };
    else if (part.fieldname === 'metadata') delivery = typeof part.value === 'string' ? JSON.parse(part.value) as Delivery : part.value as Delivery;
  }
  return { delivery, file };
}

async function temporaryMessage(delivery: Delivery): Promise<MessageRef & { threadId?: number } | null> {
  if (!delivery.temporaryMessageId) return null;
  const { ephemeralId, threadId } = await readPending(delivery.jobId);
  return { chatId: delivery.chatId, messageId: delivery.temporaryMessageId, ephemeralId, threadId, userId: delivery.userId };
}

async function deliver(telegram: Telegram, delivery: Delivery, file: { source: Buffer; filename: string }): Promise<Delivered> {
  const isPrivate = delivery.chatId > 0;
  const { threadId } = await readPending(delivery.jobId);
  const sent = await send(telegram, {
    chatId: delivery.chatId, threadId, replyTo: delivery.commandMessageId ?? undefined,
    receiverUserId: delivery.ephemeral && !isPrivate ? delivery.userId : undefined,
  }, { type: 'photo', file, text: delivery.caption ?? undefined, markup: delivery.buttons?.length ? { inline_keyboard: delivery.buttons } : undefined });
  if (delivery.discardMessage) await remove(telegram, { chatId: delivery.chatId, messageId: sent.message_id, ephemeralId: sent.ephemeral_message_id, userId: delivery.userId });
  return { fileId: sent.photo?.at(-1)?.file_id, messageId: sent.message_id || sent.ephemeral_message_id! };
}

/** A espera vira o aviso de erro. O worker não repete esta chamada, então o aviso é enviado no melhor esforço. */
async function reportFailure(telegram: Telegram, delivery: Delivery, pending: MessageRef & { threadId?: number } | null): Promise<void> {
  if (delivery.discardMessage) return pending ? remove(telegram, pending) : undefined;
  const content = { text: FAILURE_TEXT, reply_markup: { inline_keyboard: [] } };
  if (pending && await edit(telegram, pending, 'MessageText', content).then(() => true, () => false)) return;
  await send(telegram, { chatId: delivery.chatId, threadId: pending?.threadId, replyTo: delivery.commandMessageId ?? undefined, receiverUserId: delivery.ephemeral && delivery.chatId < 0 ? delivery.userId : undefined },
    { type: 'text', text: FAILURE_TEXT }).catch(() => undefined);
}
