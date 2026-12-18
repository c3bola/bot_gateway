import { redisClient } from './redis';

export class IdempotencyManager {
  private static readonly DEDUPLICATION_TTL = 600;

  /** Sem Redis, aceita o update: processar duas vezes é melhor do que perder a mensagem. */
  public static async isNewUpdate(botId: string, updateId: number): Promise<boolean> {
    const key = `fnbr:idempotency:${botId}:${updateId}`;
    try {
      return await redisClient.set(key, '1', { NX: true, EX: this.DEDUPLICATION_TTL }) !== null;
    } catch (error) {
      console.error(`[IdempotencyManager] Falha ao checar duplicidade para ${key}:`, error);
      return true;
    }
  }
}
