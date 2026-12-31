import { Telegram } from 'telegraf';
import { config } from '../../config/env';

/** Registra no Telegram o endereço do bot. `chat_member` só chega quando pedido; o GuardaOi depende dele para boas-vindas e regras. */
export async function registerWebhook(botId: string, token: string): Promise<string> {
  if (!config.PUBLIC_WEBHOOK_URL) throw new Error('Defina PUBLIC_WEBHOOK_URL com o endereço público do gateway (https).');
  const url = `${config.PUBLIC_WEBHOOK_URL}/webhook/${botId}`;
  await new Telegram(token, { apiRoot: config.TELEGRAM_API_ROOT }).setWebhook(url, {
    allowed_updates: ['message', 'callback_query', 'inline_query', 'chat_member', 'my_chat_member'],
    secret_token: config.TELEGRAM_WEBHOOK_SECRET || undefined,
  }).catch((error: unknown) => {
    // Erros de rede trazem o endereço chamado, com o token.
    throw new Error((error instanceof Error ? error.message : 'falha desconhecida').replaceAll(token, '***'));
  });
  return url;
}
