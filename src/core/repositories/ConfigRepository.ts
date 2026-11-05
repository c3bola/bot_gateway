import { dbPool } from '../database';

export interface BotSettingsRecord {
  is_enabled: boolean;
  config_data: any;
}

export class ConfigRepository {
  public async getGroupBotSettings(platformChatId: string, botId: string): Promise<BotSettingsRecord | null> {
    const query = `
      SELECT s.config_data, s.is_enabled
      FROM fnbr_community.tb_comunidade_bot_setting s
      JOIN fnbr_community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade
      JOIN fnbr_community.tb_bot b ON b.id_bot = s.fk_id_bot
      WHERE c.platform_id = $1 AND b.id_bot = $2 AND c.status = 'active'
    `;

    try {
      const { rows } = await dbPool.query(query, [platformChatId, botId]);
      return rows.length > 0 ? rows[0] : null;
    } catch (error) {
      console.error(`[ConfigRepository] Erro ao buscar config do grupo ${platformChatId} para o bot ${botId}:`, error);
      throw error;
    }
  }

  public async getLogSettings(botId: string): Promise<any | null> {
    const query = `
      SELECT config_data 
      FROM fnbr_community.tb_comunidade_bot_setting 
      WHERE config_data ? 'logs' AND fk_id_bot = $1
      LIMIT 1
    `;

    try {
      const { rows } = await dbPool.query(query, [botId]);
      return rows.length > 0 ? rows[0].config_data.logs : null;
    } catch (error) {
      console.error(`[ConfigRepository] Erro ao buscar configurações de log para o bot ${botId}:`, error);
      return null;
    }
  }
}

export const configRepository = new ConfigRepository();