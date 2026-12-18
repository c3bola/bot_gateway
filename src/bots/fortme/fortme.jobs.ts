import { redisClient } from '../../core/redis';

const HOUR = 3600;
const MAX_LOCAL = 2000;

/** Dados da espera que a fila da API não guarda: o tópico e o ID da mensagem visível só para a pessoa. */
export interface PendingMessage { threadId?: number; ephemeralId?: number }

const key = (jobId: string) => `fnbr:fortme-job:${jobId}`;
const localPending = new Map<string, { value: PendingMessage; expiresAt: number }>();

function storeLocal(jobId: string, pending: PendingMessage): void {
  const now = Date.now();
  if (localPending.size >= MAX_LOCAL) {
    for (const [id, entry] of localPending) {
      if (entry.expiresAt <= now) localPending.delete(id);
    }
    if (localPending.size >= MAX_LOCAL) localPending.delete(localPending.keys().next().value!);
  }
  const previous = localPending.get(jobId)?.value ?? {};
  localPending.set(jobId, { value: { ...previous, ...pending }, expiresAt: now + 6 * HOUR * 1000 });
}

export async function rememberPending(jobId: string, pending: PendingMessage): Promise<void> {
  storeLocal(jobId, pending);
  const merged = localPending.get(jobId)?.value ?? pending;
  await redisClient.set(key(jobId), JSON.stringify(merged), { EX: 6 * HOUR }).catch(() => undefined);
}

export async function readPending(jobId: string): Promise<PendingMessage> {
  const value = await redisClient.get(key(jobId)).catch(() => null);
  if (value) {
    try {
      return JSON.parse(value) as PendingMessage;
    } catch {
      // fallback abaixo
    }
  }
  const local = localPending.get(jobId);
  return local && local.expiresAt > Date.now() ? local.value : {};
}
