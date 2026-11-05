import 'dotenv/config';

export const config = {
  PORT: Number(process.env.PORT) || 3010,
  NODE_ENV: process.env.NODE_ENV || 'development',
  CORS_ORIGIN: process.env.CORS_ORIGIN || '*',
  
  DB_HOST: process.env.DB_HOST || '127.0.0.1',
  DB_USER: process.env.DB_USER || 'postgres',
  DB_PASSWORD: process.env.DB_PASSWORD || '',
  DB_NAME: process.env.DB_NAME || 'fnbr_community',
  DB_PORT: Number(process.env.DB_PORT) || 5432,
  
  REDIS_URL: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  GATEWAY_SECRET: process.env.GATEWAY_SECRET || 'fnbr-gateway-secret-dev',
  
  LOGGER_BOT_TOKEN: process.env.LOGGER_BOT_TOKEN || '',
};