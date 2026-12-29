import { dbPool } from '../database';
import { BotRuntimeStatus } from '../running';

export interface ActiveBot {
  id_bot: string; 
  bot_token: string;
  category: string;
  status: BotRuntimeStatus;
  /** Bot original quando este é uma cópia. */
  fk_id_source_bot: string | null;
}

export class BotRepository {
  /** Tokens de todos os bots, também dos desligados: o login pode usar um deles. */
  public async getTokens(): Promise<string[]> {
    const { rows } = await dbPool.query<{ bot_token: string }>("SELECT bot_token FROM bot_engine.tb_bot WHERE bot_token ~ '^[0-9]+:'");
    return rows.map((row) => row.bot_token);
  }

  /** Também os parados: eles respondem que estão em manutenção ou desligados. Sem um token de verdade não há como atender. */
  public async getActiveBots(): Promise<ActiveBot[]> {
    const query = `
      SELECT id_bot, bot_token, category, status, fk_id_source_bot
      FROM bot_engine.tb_bot
      WHERE is_active = true AND (status = 'online' OR bot_token ~ '^[0-9]+:')
      ORDER BY fk_id_source_bot IS NOT NULL, sort_order
    `;
    
    try {
      const { rows } = await dbPool.query(query);
      return rows;
    } catch (error) {
      console.error('[BotRepository] Erro ao buscar bots ativos:', error);
      throw error;
    }
  }

  /** Também devolve bots desligados: é assim que uma cópia nova é iniciada. */
  public async find(id: string): Promise<ActiveBot | undefined> {
    const { rows } = await dbPool.query(
      'SELECT id_bot, bot_token, category, status, fk_id_source_bot FROM bot_engine.tb_bot WHERE id_bot = $1 AND is_active', [id]);
    return rows[0];
  }
}

export const botRepository = new BotRepository();