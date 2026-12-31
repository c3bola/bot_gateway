import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { once } from '../../core/cache';
import { redisClient } from '../../core/redis';
import { every, Schedule } from '../../core/jobs/schedule';
import { esc, saoPauloNow } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { isPermanent, sleep } from '../../core/telegram/message';
import { settleBanVotes } from './ban-votes';
import { restoreClubMember } from '../../core/telegram/clubTitle';
import { lift } from './moderation.actions';
import { runNightMode } from './nightmode';
import { settlePromotions } from './promotions';

const REPORT_TIME = '21:00';
const TWO_DAYS = 2 * 86_400;
const MAX_RETRIES = 5;

const counterKey = (botId: string, date: string) => `fnbr:gif-report:${botId}:${date}`;

interface PendingLift { type: 'ban' | 'mute'; telegramUserId: number; chatIds: number[]; attempts: number }
interface PendingDelete { chatId: number; messageId: number; kind?: 'gif' | 'notice'; attempts: number }

export function guardaoiSchedules(bot: Telegraf, runtime: BotRuntime): Schedule[] {
  const { botId } = runtime;
  const retryLifts: PendingLift[] = [];
  const retryDeletes: PendingDelete[] = [];

  return [
    every(20, `modo noturno de ${botId}`, () => runNightMode(bot.telegram, runtime)),

    every(30, `punições vencidas de ${botId}`, async () => {
      const fresh = (await runtime.expiredActions()).map((action) => ({
        type: action.type, telegramUserId: action.telegramUserId, chatIds: action.chatIds, attempts: 0,
      }));
      const batch = [...retryLifts.splice(0, retryLifts.length), ...fresh];
      for (const action of batch) {
        const failedChats = await lift(bot.telegram, action.type, action.telegramUserId, action.chatIds);
        // O fim da punição devolve os direitos do Clubinho.
        await restoreClubMember(action.telegramUserId).catch(() => undefined);
        if (!failedChats.length) continue;
        if (action.attempts + 1 < MAX_RETRIES) {
          retryLifts.push({ ...action, chatIds: failedChats, attempts: action.attempts + 1 });
        } else {
          await sendLog(bot.telegram, runtime, 'erro',
            `#ERRO ⚠️ <b>Falha ao encerrar punição vencida</b>\n\n<b>• Tipo:</b> ${action.type}\n<b>• Usuário:</b> ${runtime.userTag(action.telegramUserId, action.chatIds[0])}\n<b>• Grupos com falha:</b> <code>${failedChats.join(', ')}</code>`);
        }
      }
    }),

    every(15, `votações de ${botId}`, () => settleBanVotes(bot.telegram, runtime)),

    every(60, `divulgações de ${botId}`, () => settlePromotions(bot.telegram, runtime)),

    every(20, `limpeza de ${botId}`, async () => {
      const fresh = (await runtime.dueDeletions()).map((item) => ({ ...item, attempts: 0 }));
      const batch = [...retryDeletes.splice(0, retryDeletes.length), ...fresh];
      const { date } = saoPauloNow();
      const deletedGifs = new Map<number, number>();
      for (const item of batch) {
        const deleted = await bot.telegram.deleteMessage(item.chatId, item.messageId).then(() => true, (error) => {
          if (!isPermanent(error) && item.attempts + 1 < MAX_RETRIES) {
            retryDeletes.push({ ...item, attempts: item.attempts + 1 });
            return false;
          }
          // Já apagada por alguém ou sem permissão: não repete e não conta como apagada pelo bot.
          return false;
        });
        if (deleted && item.kind === 'gif') {
          deletedGifs.set(item.chatId, (deletedGifs.get(item.chatId) ?? 0) + 1);
        }
        await sleep(40);
      }
      for (const [chatId, total] of deletedGifs) {
        await redisClient.hIncrBy(counterKey(botId, date), String(chatId), total).then(() => redisClient.expire(counterKey(botId, date), TWO_DAYS)).catch(() => undefined);
      }
    }),

    every(60, `relatório de GIFs de ${botId}`, async () => {
      const { date, time } = saoPauloNow();
      if (time < REPORT_TIME || !await once(`gif-report:${botId}:${date}`, TWO_DAYS)) return;
      const totals = await redisClient.hGetAll(counterKey(botId, date)).catch(() => ({} as Record<string, string>));
      const names = new Map((await runtime.communities()).map((group) => [String(group.chatId), group.name]));
      const lines = Object.entries(totals).map(([chatId, total]) => `• <b>${esc(names.get(chatId) ?? chatId)}:</b> ${total} itens`);
      if (!lines.length) return;
      const sum = Object.values(totals).reduce((total, value) => total + Number(value), 0);
      await sendLog(bot.telegram, runtime, 'rotinas',
        `#ROTINA 🎬 <b>Relatório Diário de GIFs e Stickers</b>\n\n<b>📅 Data:</b> ${date.split('-').reverse().join('/')}\n\n<b>🗑️ Total deletado:</b> ${sum}\n\n<b>📊 Por grupo:</b>\n${lines.join('\n')}`);
    }),
  ];
}
