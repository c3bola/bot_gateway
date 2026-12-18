import { redisClient } from './redis';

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

/** Verdadeiro apenas para a primeira chamada com esta chave dentro do prazo. */
export async function once(key: string, ttlSeconds: number): Promise<boolean> {
  return await redisClient.set(`fnbr:once:${key}`, '1', { NX: true, EX: ttlSeconds }).catch(() => 'OK') !== null;
}
