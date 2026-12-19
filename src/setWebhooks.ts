import { dbPool } from './core/database';
import { botRepository } from './core/repositories/BotRepository';
import { registerWebhook } from './core/telegram/webhook';

/** Registra no Telegram o endereço de cada bot ativo. Uso: `npm run webhooks:set`. */
async function main(): Promise<void> {
  for (const { id_bot, bot_token } of await botRepository.getActiveBots()) {
    try {
      console.log(`✅ ${id_bot}: ${await registerWebhook(id_bot, bot_token)}`);
    } catch (error) {
      console.error(`❌ ${id_bot}: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => dbPool.end());
