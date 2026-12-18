import { TelegramError } from 'telegraf';
import { apiRequest } from '../api/client';
import { BotRegistry } from '../BotRegistry';
import { isPermanent, sendExtra, sleep, withRetry } from '../telegram/message';
import { every, Schedule } from './schedule';

interface Delivery {
  botId: string; announcementId: string; communityId: string; chatId: number; title: string; content: string;
  sourceChatId: number | null; sourceMessageId: number | null;
}

/** Busca na API os avisos na hora de sair (painel e `/broadcast`) e informa o resultado de cada grupo. */
export function startAnnouncements(bots: BotRegistry): Schedule {
  return every(15, 'avisos', async () => {
    for (const delivery of await apiRequest<Delivery[]>('POST', '/bot-deliveries/claim')) {
      const result = await deliver(bots, delivery);
      await apiRequest('POST', `/bot-deliveries/${delivery.announcementId}/${delivery.communityId}`, result);
      await sleep(50);
    }
  });
}

async function deliver(bots: BotRegistry, { botId, chatId, content, title, sourceChatId, sourceMessageId }: Delivery) {
  const telegram = bots.get(botId)?.telegraf.telegram;
  if (!telegram) return { error: 'O bot não está ativo no gateway.' };
  try {
    const { message_id: messageId } = await withRetry(() => sourceChatId && sourceMessageId
      ? telegram.copyMessage(chatId, sourceChatId, sourceMessageId)
      : telegram.sendMessage(chatId, content || title, sendExtra({})));
    return { messageId };
  } catch (error) {
    const description = error instanceof TelegramError ? error.description : 'Falha de comunicação com o Telegram.';
    return { error: description.slice(0, 500), permanent: isPermanent(error) };
  }
}
