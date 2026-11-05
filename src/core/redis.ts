import { createClient } from 'redis';
import { config } from '../config/env';

export const redisClient = createClient({
  url: config.REDIS_URL,
  socket: {
    // Política de reconexão (backoff)
    reconnectStrategy: (retries) => {
      console.warn(`[Redis] Tentando reconectar... (Tentativa ${retries})`);
      return Math.min(retries * 50, 2000); 
    }
  }
});

redisClient.on('error', (err) => {
  console.error('[Redis Error]', err);
});

redisClient.on('ready', () => {
  console.log('📦 Conectado ao Redis com sucesso.');
});

export const connectRedis = async () => {
  try {
    await redisClient.connect();
  } catch (error) {
    console.error('[Redis] Falha ao conectar na inicialização:', error);
    throw error;
  }
};

export const closeRedis = async () => {
  await redisClient.quit();
  console.log('📦 Conexão com o Redis encerrada.');
};