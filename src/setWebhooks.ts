import { Telegram } from 'telegraf';
import { config } from './config/env';
import { dbPool } from './core/database';
import { botRepository } from './core/repositories/BotRepository';

/** Registra no Telegram o endereço de cada bot ativo. Uso: `npm run webhooks:set`. */
async function main(): Promise<void> {
  if (!config.PUBLIC_WEBHOOK_URL) throw new Error('Defina PUBLIC_WEBHOOK_URL com o endereço público do gateway (https).');
  for (const { id_bot, bot_token } of await botRepository.getActiveBots()) {
    const url = `${config.PUBLIC_WEBHOOK_URL}/webhook/${id_bot}`;
    try {
      await new Telegram(bot_token, { apiRoot: config.TELEGRAM_API_ROOT }).setWebhook(url, {
        // chat_member só chega quando pedido; o GuardaOi depende dele para boas-vindas e regras.
        allowed_updates: ['message', 'callback_query', 'chat_member', 'my_chat_member'],
        secret_token: config.TELEGRAM_WEBHOOK_SECRET || undefined,
      });
      console.log(`✅ ${id_bot}: ${url}`);
    } catch (error) {
      console.error(`❌ ${id_bot}: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => dbPool.end());
