import { redisClient } from '../../core/redis';

const HOUR = 3600;

/** Dados da espera que a fila da API não guarda: o tópico e o ID da mensagem visível só para a pessoa. */
export interface PendingMessage { threadId?: number; ephemeralId?: number }

const key = (jobId: string) => `fnbr:fortme-job:${jobId}`;

export async function rememberPending(jobId: string, pending: PendingMessage): Promise<void> {
  await redisClient.set(key(jobId), JSON.stringify(pending), { EX: 6 * HOUR }).catch(() => undefined);
}

export async function readPending(jobId: string): Promise<PendingMessage> {
  const value = await redisClient.get(key(jobId)).catch(() => null);
  return value ? JSON.parse(value) as PendingMessage : {};
}
