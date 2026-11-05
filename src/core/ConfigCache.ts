import { configRepository, BotSettingsRecord } from './repositories/ConfigRepository';
import { redisClient } from './redis';

export interface GroupBotConfig {
  isEnabled: boolean;
  configData: any;
}

export class ConfigCache {
  private static instance: ConfigCache;
  
  // Define um TTL finito (ex: 1 hora) para segurança e renovação
  private readonly TTL_SECONDS = 3600; 

  private constructor() {}

  public static getInstance(): ConfigCache {
    if (!ConfigCache.instance) {
      ConfigCache.instance = new ConfigCache();
    }
    return ConfigCache.instance;
  }

  // Geração centralizada da chave de cache
  private buildCacheKey(chatId: string | number, botId: string): string {
    return `fnbr:bot-config:v1:${chatId}:${botId}`;
  }

  public async getConfig(platformChatId: number | string, botSlug: string): Promise<GroupBotConfig | null> {
    const cacheKey = this.buildCacheKey(platformChatId, botSlug);
    
    try {
      // 1. Tenta buscar do Redis primeiro
      const cachedData = await redisClient.get(cacheKey);
      if (cachedData) {
        return JSON.parse(cachedData) as GroupBotConfig;
      }
    } catch (err) {
      // Falha no Redis não deve derrubar a aplicação, faz fallback para o Postgres
      console.warn(`[ConfigCache] Erro ao ler do Redis, fazendo fallback para DB. Chave: ${cacheKey}`, err);
    }

    // 2. Fallback para o PostgreSQL (Fonte da verdade)
    const record: BotSettingsRecord | null = await configRepository.getGroupBotSettings(
      platformChatId.toString(), 
      botSlug
    );

    if (!record) {
      return null;
    }

    const config: GroupBotConfig = {
      isEnabled: record.is_enabled,
      configData: record.config_data
    };

    // 3. Salva no Redis com TTL finito
    try {
      await redisClient.set(cacheKey, JSON.stringify(config), {
        EX: this.TTL_SECONDS
      });
    } catch (err) {
      console.error(`[ConfigCache] Falha ao salvar cache no Redis para a chave: ${cacheKey}`, err);
    }

    return config;
  }

  // Método agora deve ser assíncrono para invalidar remotamente
  public async invalidateConfig(platformChatId: number | string, botSlug: string): Promise<void> {
    const cacheKey = this.buildCacheKey(platformChatId, botSlug);
    try {
      await redisClient.del(cacheKey);
      console.log(`[ConfigCache] Cache invalidado no Redis para a chave: ${cacheKey}`);
    } catch (err) {
      console.error(`[ConfigCache] Falha ao invalidar cache no Redis para a chave: ${cacheKey}`, err);
    }
  }
}

export const configCache = ConfigCache.getInstance();