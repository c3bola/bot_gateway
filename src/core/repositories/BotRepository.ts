import { dbPool } from '../database';

export interface ActiveBot {
  id_bot: string; 
  bot_token: string;
  category: string;
}

export class BotRepository {
  public async getActiveBots(): Promise<ActiveBot[]> {
    const query = `
      SELECT id_bot, bot_token, category 
      FROM fnbr_community.tb_bot 
      WHERE is_active = true AND status = 'online'
    `;
    
    try {
      const { rows } = await dbPool.query(query);
      return rows;
    } catch (error) {
      console.error('[BotRepository] Erro ao buscar bots ativos:', error);
      throw error;
    }
  }
}

export const botRepository = new BotRepository();