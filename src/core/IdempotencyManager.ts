import { redisClient } from './redis';

export class IdempotencyManager {
  // Define quanto tempo o sistema vai lembrar de um update_id (ex: 10 minutos)
  private static readonly DEDUPLICATION_TTL = 600;

  /**
   * Tenta registrar a atualização. Retorna 'true' se for nova, 'false' se for duplicada.
   */
  public static async isNewUpdate(botId: string, updateId: number): Promise<boolean> {
    if (!updateId) return true; // Se não tiver ID (cenário improvável), deixa passar

    const key = `fnbr:idempotency:${botId}:${updateId}`;

    try {
      // O comando SET com opção 'NX' (Not eXists) só insere se a chave não existir.
      // Retorna "OK" (ou true no Node Redis atual) se inseriu com sucesso.
      const result = await redisClient.set(key, '1', {
        NX: true,
        EX: this.DEDUPLICATION_TTL
      });

      return result !== null; // Se result for null, a chave já existia (duplicata)
    } catch (error) {
      console.error(`[IdempotencyManager] Falha ao checar duplicidade para ${key}:`, error);
      // Em caso de falha do Redis, assumimos 'true' para não travar o funcionamento do bot
      return true;
    }
  }
}