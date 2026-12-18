import { isDeepStrictEqual } from 'util';
import { FastifyInstance, FastifyReply } from 'fastify';
import { applyModeration, ModerationOrder } from '../bots/guardaoi/moderation.actions';
import { applyGeneralPermissions } from '../bots/guardaoi/nightmode';
import { announceResult, notifySubscribers, publishGiveaway } from '../bots/sorteio/giveaway.messages';
import { revokeSubscription } from '../bots/sorteio/club.access';
import { runInBackground } from '../bots/sorteio/background';
import { Giveaway } from './api/types';
import { BotRegistry, RunningBot } from './BotRegistry';
import { requireGatewaySecret } from './internalAuth';

/** Operações no Telegram pedidas pela API (painel administrativo). Erros voltam como `{ message }`, que o painel mostra. */
export async function registerInternalRoutes(fastify: FastifyInstance, bots: BotRegistry): Promise<void> {
  await fastify.register(async (routes) => {
    routes.addHook('onRequest', requireGatewaySecret);
    const unavailable = (reply: FastifyReply, name: string) => reply.status(503).send({ message: `O bot ${name} não está ativo no gateway.` });

    routes.post<{ Body: { botId?: string; chatId?: string } }>('/api/cache/invalidate', async (request, reply) => {
      const bot = bots.get(request.body?.botId ?? '');
      if (!bot) return reply.status(404).send({ message: 'Bot não encontrado.' });
      const { runtime, telegraf } = bot;
      const chatId = Number(request.body.chatId);
      const before = await runtime.community(chatId);
      await runtime.forgetCommunities();
      const after = await runtime.community(chatId);
      // Permissões alteradas no painel valem na hora, sem esperar o próximo /open.
      if (bot.kind === 'guardaoi' && before && after && !isDeepStrictEqual(before.config.permissions.general, after.config.permissions.general)) {
        await applyGeneralPermissions(telegraf.telegram, after).catch((error) => request.log.warn(error, 'Permissões do grupo não aplicadas'));
      }
      return { ok: true };
    });

    routes.post<{ Params: { botId: string }; Body: ModerationOrder }>('/internal/bots/:botId/moderate', async (request, reply) => {
      const bot = bots.get(request.params.botId);
      return bot?.kind === 'guardaoi' ? applyModeration(bot.telegraf.telegram, bot.runtime, request.body) : unavailable(reply, request.params.botId);
    });

    const withRaffleBot = (path: string, run: (bot: RunningBot, body: any) => Promise<unknown>) => routes.post(path, async (request, reply) => {
      const bot = bots.ofKind('sorteio')[0];
      return bot ? run(bot, request.body) : unavailable(reply, 'de sorteios');
    });
    withRaffleBot('/internal/giveaways/publish', async ({ telegraf, runtime }, { giveaway }: { giveaway: Giveaway }) => {
      const sent = await publishGiveaway(telegraf.telegram, giveaway);
      runInBackground(`avisar assinantes do sorteio ${giveaway.number}`, () => notifySubscribers(telegraf.telegram, runtime, giveaway, sent.messageId));
      return sent;
    });
    withRaffleBot('/internal/giveaways/result', async ({ telegraf }, { giveaway }: { giveaway: Giveaway }) => {
      await announceResult(telegraf.telegram, giveaway);
      return { ok: true };
    });
    withRaffleBot('/internal/subscriptions/revoke', async (bot, { subscriptionId, telegramUserId }: { subscriptionId: number; telegramUserId: number }) => {
      await revokeSubscription(bot.telegraf.telegram, bot.runtime, subscriptionId, telegramUserId);
      return { ok: true };
    });
  });
}
