import 'dotenv/config';

const DEV_SECRET = 'fnbr-gateway-secret-dev';

export const config = {
  PORT: Number(process.env.PORT) || 3015,
  NODE_ENV: process.env.NODE_ENV || 'development',
  CORS_ORIGIN: process.env.CORS_ORIGIN || '*',
  
  DB_HOST: process.env.DB_HOST || '127.0.0.1',
  DB_USER: process.env.DB_USER || 'postgres',
  DB_PASSWORD: process.env.DB_PASSWORD || '',
  DB_NAME: process.env.DB_NAME || 'fnbr_community',
  DB_PORT: Number(process.env.DB_PORT) || 5432,
  
  REDIS_URL: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  GATEWAY_SECRET: process.env.GATEWAY_SECRET || DEV_SECRET,

  FNBR_API_BASE_URL: (process.env.FNBR_API_BASE_URL || 'http://127.0.0.1:3010/api/v1').replace(/\/+$/, ''),
  FNBR_API_TOKEN: process.env.FNBR_API_TOKEN || '',
  FNBR_API_TIMEOUT_MS: Number(process.env.FNBR_API_TIMEOUT_MS) || 10000,

  // Servidor próprio da Bot API; vazio usa api.telegram.org.
  TELEGRAM_API_ROOT: process.env.TELEGRAM_API_ROOT || 'https://api.telegram.org',
  // Quando definido, o webhook só aceita updates com o cabeçalho X-Telegram-Bot-Api-Secret-Token igual.
  TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET || '',
  // URL pública usada por `npm run webhooks:set`.
  PUBLIC_WEBHOOK_URL: (process.env.PUBLIC_WEBHOOK_URL || '').replace(/\/+$/, ''),

  LOGGER_BOT_TOKEN: process.env.LOGGER_BOT_TOKEN || '',
};

if (config.NODE_ENV === 'production') {
  if (config.GATEWAY_SECRET === DEV_SECRET) {
    throw new Error('Defina GATEWAY_SECRET antes de subir o gateway em produção.');
  }
  if (!config.FNBR_API_TOKEN) {
    throw new Error('Defina FNBR_API_TOKEN antes de subir o gateway em produção.');
  }
  if (!config.TELEGRAM_WEBHOOK_SECRET) {
    console.error('[Segurança] TELEGRAM_WEBHOOK_SECRET não está definido em produção. Defina o segredo e execute npm run webhooks:set.');
  }
}
