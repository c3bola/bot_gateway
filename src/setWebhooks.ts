import { existsSync } from 'node:fs';
import path from 'node:path';
import { Telegram } from 'telegraf';
import { config } from './config/env';
import { dbPool } from './core/database';
import { botRepository } from './core/repositories/BotRepository';
import { syncEnvTokens } from './core/telegram/envTokens';
import { registerWebhook } from './core/telegram/webhook';

/** Os .env que repetem o token de algum bot, e o processo que precisa reiniciar para ler o novo. */
const ENV_FILES = [
  { label: 'bot_gateway/.env', file: path.resolve(__dirname, '../.env'), process: 'bot-gateway' },
  { label: 'API-FNBR/src/.env', file: path.resolve(__dirname, '../../API-FNBR/src/.env'), process: 'fnbr-api' },
];

/** Leva para os .env os tokens trocados no banco. Um problema aqui só avisa: os webhooks são registrados do mesmo jeito. */
async function updateEnvFiles(): Promise<void> {
  const tokens = await botRepository.getTokens();
  const isValid = (token: string) => new Telegram(token, { apiRoot: config.TELEGRAM_API_ROOT }).getMe().then(() => true, () => false);
  const restart: string[] = [];
  for (const { label, file, process: name } of ENV_FILES) {
    if (!existsSync(file)) continue;
    try {
      const { updated, unknown, rejected } = await syncEnvTokens(file, tokens, isValid);
      if (updated.length) { console.log(`🔑 ${label}: ${updated.join(', ')} com o token novo.`); restart.push(name); }
      if (rejected.length) console.warn(`⚠️ ${label}: ${rejected.join(', ')} não mudou, porque o Telegram não confirmou o token que está no banco.`);
      if (unknown.length) console.warn(`⚠️ ${label}: ${unknown.join(', ')} é de um bot que não está no banco. Se você revogou esse token, troque à mão.`);
    } catch (error) {
      console.warn(`⚠️ ${label}: não foi possível atualizar (${error instanceof Error ? error.message : error}).`);
    }
  }
  if (restart.length) console.log(`👉 Para usar os tokens novos dos .env: pm2 restart ${restart.join(' ')} --update-env`);
}

/** Registra no Telegram o endereço de cada bot ativo e atualiza os tokens repetidos nos .env. Uso: `npm run webhooks:set`. */
async function main(): Promise<void> {
  for (const { id_bot, bot_token, status } of await botRepository.getActiveBots()) {
    try {
      console.log(`✅ ${id_bot}: ${await registerWebhook(id_bot, bot_token)}`);
    } catch (error) {
      console.error(`❌ ${id_bot} (${status}): ${error instanceof Error ? error.message : error}`);
      // Um bot parado pode ter um token antigo: só avisa, sem dar o deploy como falho.
      if (status !== 'offline') process.exitCode = 1;
    }
  }
  await updateEnvFiles();
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => dbPool.end());
