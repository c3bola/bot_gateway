import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { once } from '../../core/cache';
import { redisClient } from '../../core/redis';
import { every, Schedule } from '../../core/jobs/schedule';
import { esc, saoPauloNow } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { deleteQuietly, sleep } from '../../core/telegram/message';
import { lift } from './moderation.actions';
import { runNightMode } from './nightmode';

const REPORT_TIME = '21:00';
const TWO_DAYS = 2 * 86_400;

const counterKey = (botId: string, date: string) => `fnbr:gif-report:${botId}:${date}`;

export function guardaoiSchedules(bot: Telegraf, runtime: BotRuntime): Schedule[] {
  const { botId } = runtime;
  return [
    every(20, `modo noturno de ${botId}`, () => runNightMode(bot.telegram, runtime)),

    every(30, `punições vencidas de ${botId}`, async () => {
      for (const action of await runtime.expiredActions()) await lift(bot.telegram, action.type, action.telegramUserId, action.chatIds);
    }),

    every(20, `limpeza de ${botId}`, async () => {
      const items = await runtime.dueDeletions();
      const { date } = saoPauloNow();
      for (const { chatId, messageId } of items) {
        await deleteQuietly(bot.telegram, chatId, messageId);
        await sleep(40);
      }
      for (const chatId of new Set(items.map((item) => item.chatId))) {
        const total = items.filter((item) => item.chatId === chatId).length;
        await redisClient.hIncrBy(counterKey(botId, date), String(chatId), total).then(() => redisClient.expire(counterKey(botId, date), TWO_DAYS)).catch(() => undefined);
      }
    }),

    every(60, `relatório de GIFs de ${botId}`, async () => {
      const { date, time } = saoPauloNow();
      if (time < REPORT_TIME || !await once(`gif-report:${botId}:${date}`, TWO_DAYS)) return;
      const totals = await redisClient.hGetAll(counterKey(botId, date));
      const names = new Map((await runtime.communities()).map((group) => [String(group.chatId), group.name]));
      const lines = Object.entries(totals).map(([chatId, total]) => `• <b>${esc(names.get(chatId) ?? chatId)}:</b> ${total} itens`);
      if (!lines.length) return;
      const sum = Object.values(totals).reduce((total, value) => total + Number(value), 0);
      await sendLog(bot.telegram, runtime, 'rotinas',
        `#ROTINA 🎬 <b>Relatório Diário de GIFs e Stickers</b>\n\n<b>📅 Data:</b> ${date.split('-').reverse().join('/')}\n\n<b>🗑️ Total deletado:</b> ${sum}\n\n<b>📊 Por grupo:</b>\n${lines.join('\n')}`);
    }),
  ];
}
