import { redisClient } from './redis';

const localOnce = new Map<string, number>();
const MAX_LOCAL_ONCE = 5000;

function localOnceCheck(key: string, ttlSeconds: number): boolean {
  const now = Date.now();
  const expiresAt = localOnce.get(key);
  if (expiresAt && expiresAt > now) return false;
  if (localOnce.size >= MAX_LOCAL_ONCE) {
    for (const [entryKey, expiry] of localOnce) {
      if (expiry <= now) localOnce.delete(entryKey);
    }
    if (localOnce.size >= MAX_LOCAL_ONCE) localOnce.delete(localOnce.keys().next().value!);
  }
  localOnce.set(key, now + ttlSeconds * 1000);
  return true;
}

/** Lê do Redis ou carrega e guarda. O Redis é só um atalho: se falhar, o valor vem da origem. */
export async function cached<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const hit = await redisClient.get(key).catch(() => null);
  if (hit) return JSON.parse(hit) as T;
  const value = await load();
  await redisClient.set(key, JSON.stringify(value), { EX: ttlSeconds }).catch(() => undefined);
  return value;
}

export async function forget(key: string): Promise<void> {
  await redisClient.del(key).catch((error) => console.error(`[Cache] Falha ao invalidar ${key}:`, error));
}

/** Verdadeiro apenas para a primeira chamada com esta chave dentro do prazo. Com Redis indisponível, deduplica em memória. */
export async function once(key: string, ttlSeconds: number): Promise<boolean> {
  try {
    return (await redisClient.set(`fnbr:once:${key}`, '1', { NX: true, EX: ttlSeconds })) !== null;
  } catch (error) {
    console.warn(`[Cache] Redis indisponível em once(${key}); usando fallback em memória.`, error instanceof Error ? error.message : error);
    return localOnceCheck(key, ttlSeconds);
  }
}
