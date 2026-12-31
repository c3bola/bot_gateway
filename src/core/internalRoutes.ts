import { isDeepStrictEqual } from 'util';
import { FastifyInstance, FastifyReply } from 'fastify';
import { checkChats } from '../bots/fortcards/membership';
import { GameScore, setGameScore } from '../bots/fortme/games';
import { resolveFile } from '../bots/fortme/telegram.sender';
import { deliverShopPost, ShopPost } from '../bots/lojafortnite/lojafortnite.delivery';
import { deliverLojarlShopPost, LojarlPostPayload } from '../bots/lojarl/lojarl.entry';
import { applyModeration, ModerationOrder } from '../bots/guardaoi/moderation.actions';
import { applyCurrentPermissions, setGroupStateFromPanel } from '../bots/guardaoi/nightmode';
import { closeTicketFromPanel, replyTicketFromPanel, revokeLinks } from '../bots/guardaoi/support';
import { announceResult, notifySubscribers, publishGiveaway } from '../bots/sorteio/giveaway.messages';
import { notifyMercadoPagoPix, notifyMercadoPagoUnmatched } from '../bots/sorteio/mp.payments';
import { revokeSubscription } from '../bots/sorteio/club.access';
import { runInBackground } from '../bots/sorteio/background';
import { CacheScope } from './api/runtime';
import { Giveaway, MercadoPagoNotifyPayload, MercadoPagoUnmatchedPayload, Ticket } from './api/types';
import { BotRegistry } from './BotRegistry';
import { requireGatewaySecret } from './internalAuth';
import { BotRuntimeStatus, RunningBot } from './running';
import { leaveEverywhere } from './telegram/blockedChats';
import { notifyFromPanel, notifyUnbanned } from './telegram/clubNotice';
import { syncAllClub, syncClubGroup, syncClubMember } from './telegram/clubTitle';
import { messagePerson, PersonMessage } from './telegram/message';
import { editLog, LogEdit, sendLog, testLog } from './telegram/logs';
import { reconcilePresence } from './telegram/presence';
import { createTopic } from './telegram/topics';

/** `photo`: um arquivo que já está no Telegram, um endereço da API ou a imagem em base64. */
interface PlayerMessage extends Omit<PersonMessage, 'photo'> { userId: number; text: string; photo?: { fileId?: string; fileUrl?: string; image?: string } }
const photoOf = async ({ image, ...file }: NonNullable<PlayerMessage['photo']>) => image ? { source: Buffer.from(image, 'base64'), filename: 'troca.jpg' } : resolveFile(file);

interface InvalidateBody {
  botId?: string;
  chatId?: string | number;
  scopes?: CacheScope[];
  syncPermissions?: boolean;
  botStatus?: BotRuntimeStatus;
}

/** Operações no Telegram pedidas pela API (painel administrativo). Erros voltam como `{ message }`, que o painel mostra. */
export async function registerInternalRoutes(fastify: FastifyInstance, bots: BotRegistry): Promise<void> {
  await fastify.register(async (routes) => {
    routes.addHook('onRequest', requireGatewaySecret);
    const unavailable = (reply: FastifyReply, name: string) => reply.status(503).send({ message: `O bot ${name} não está ativo no gateway.` });

    routes.post<{ Body: InvalidateBody }>('/api/cache/invalidate', async (request, reply) => {
      const body = request.body ?? {};
      const scopes: CacheScope[] = body.scopes?.length ? body.scopes : ['communities'];
      const targets = body.botId ? [bots.get(body.botId)].filter((item): item is RunningBot => Boolean(item)) : bots.all();
      if (body.botId && !targets.length) {
        if (body.botStatus === 'offline') return { ok: true };
        return reply.status(404).send({ message: 'Bot não encontrado.' });
      }
      const chatId = body.chatId !== undefined && body.chatId !== null && body.chatId !== '' ? Number(body.chatId) : NaN;

      for (const bot of targets) {
        const { runtime, telegraf } = bot;
        if (body.botStatus) bots.setStatus(bot.id, body.botStatus);
        const wantsCommunities = scopes.includes('communities');
        const before = bot.kind === 'guardaoi' && wantsCommunities && Number.isFinite(chatId)
          ? await runtime.community(chatId).catch(() => undefined) : undefined;
        await runtime.forget(...scopes);
        if (bot.kind === 'guardaoi' && wantsCommunities && Number.isFinite(chatId)) {
          const after = await runtime.community(chatId).catch(() => undefined);
          // Sempre sincroniza permissões quando o painel salvou config/ativou moderação (evita falha em cache frio).
          const changed = !before || !isDeepStrictEqual(before.config.permissions, after?.config.permissions);
          if (after && (body.syncPermissions || changed)) {
            await applyCurrentPermissions(telegraf.telegram, after).catch((error) => request.log.warn(error, 'Permissões do grupo não aplicadas'));
          }
        }
      }
      return { ok: true };
    });

    routes.post<{ Params: { botId: string }; Body: { chatId?: number } }>('/internal/bots/:botId/presence', async (request, reply) => {
      const bot = bots.get(request.params.botId);
      return bot ? reconcilePresence(bot.telegraf.telegram, bot.runtime, request.body?.chatId) : unavailable(reply, request.params.botId);
    });

    routes.post<{ Params: { botId: string }; Body: { chatId: number; name: string } }>('/internal/bots/:botId/topics', async (request, reply) => {
      const bot = bots.get(request.params.botId);
      return bot ? createTopic(bot.telegraf.telegram, request.body.chatId, request.body.name) : unavailable(reply, request.params.botId);
    });

    // Grupo ou canal bloqueado no painel: nenhum bot fica nele.
    routes.post<{ Body: { chatId: number } }>('/internal/chats/leave', async ({ body }) => ({ results: await leaveEverywhere(bots.all(), body.chatId) }));

    // Missões do FortCards que pedem para participar de um canal ou grupo.
    routes.post<{ Params: { botId: string }; Body: { userId: number; chats: string[] } }>('/internal/bots/:botId/memberships', async (request, reply) => {
      const bot = bots.get(request.params.botId);
      return bot ? checkChats(bot.telegraf.telegram, request.body.userId, request.body.chats) : unavailable(reply, request.params.botId);
    });

    // Aviso no privado de uma pessoa. A recusa do Telegram volta na resposta, para a API saber se vale tentar de novo.
    routes.post<{ Params: { botId: string }; Body: PlayerMessage }>('/internal/bots/:botId/message', { bodyLimit: 15 * 1024 * 1024 }, async (request, reply) => {
      const bot = bots.get(request.params.botId);
      if (!bot) return unavailable(reply, request.params.botId);
      const { userId, text, link, buttons, photo } = request.body;
      return messagePerson(bot.telegraf.telegram, userId, text, { link, buttons, photo: photo && await photoOf(photo).catch((error) => { request.log.warn(error, 'O aviso vai sem a imagem'); return undefined; }) });
    });

    // Placar de uma partida que a API já conferiu.
    routes.post<{ Params: { botId: string }; Body: GameScore }>('/internal/bots/:botId/game-score', async (request, reply) => {
      const bot = bots.get(request.params.botId);
      return bot ? setGameScore(bot.telegraf.telegram, request.body) : unavailable(reply, request.params.botId);
    });

    // As imagens vêm no corpo, que passa do limite padrão de 1 MB.
    routes.post<{ Params: { botId: string }; Body: LojarlPostPayload }>('/internal/bots/:botId/lojarl-post', { bodyLimit: 40 * 1024 * 1024 }, async (request, reply) => {
      const bot = bots.get(request.params.botId);
      return bot ? deliverLojarlShopPost(bot.telegraf.telegram, request.body) : unavailable(reply, request.params.botId);
    });

    routes.post<{ Params: { botId: string }; Body: ShopPost }>('/internal/bots/:botId/fortnite-shop-post', { bodyLimit: 40 * 1024 * 1024 }, async (request, reply) => {
      const bot = bots.get(request.params.botId);
      return bot ? { results: await deliverShopPost(bot.telegraf.telegram, request.body) } : unavailable(reply, request.params.botId);
    });

    routes.post<{ Params: { botId: string } }>('/internal/bots/:botId/start', async (request, reply) => {
      try {
        await bots.start(request.params.botId);
        return { ok: true };
      } catch (error) {
        request.log.warn(error, 'Bot não iniciado');
        return reply.status(502).send({ message: `O bot não foi ativado: ${error instanceof Error ? error.message : 'falha desconhecida'}` });
      }
    });

    routes.post<{ Params: { botId: string }; Body: { purpose: string } }>('/internal/bots/:botId/log-test', async (request, reply) => {
      const bot = bots.get(request.params.botId);
      return bot ? testLog(bot.telegraf.telegram, bot.runtime, request.body.purpose, bot.kind) : unavailable(reply, request.params.botId);
    });

    // Registro da auditoria do painel. A entrega aparece nos logs do bot, como a dos outros assuntos.
    routes.post<{ Params: { botId: string }; Body: { kind: string; html: string } }>('/internal/bots/:botId/log', async (request, reply) => {
      const bot = bots.get(request.params.botId);
      if (!bot) return unavailable(reply, request.params.botId);
      return { delivered: await sendLog(bot.telegraf.telegram, bot.runtime, request.body.kind, request.body.html) !== null };
    });

    routes.post<{ Params: { botId: string }; Body: LogEdit }>('/internal/bots/:botId/log-edit', async (request, reply) => {
      const bot = bots.get(request.params.botId);
      if (!bot) return unavailable(reply, request.params.botId);
      await editLog(bot.telegraf.telegram, request.body);
      return { ok: true };
    });

    routes.post<{ Params: { botId: string }; Body: ModerationOrder }>('/internal/bots/:botId/moderate', async (request, reply) => {
      const bot = bots.get(request.params.botId);
      return bot?.kind === 'guardaoi' ? applyModeration(bot.telegraf.telegram, bot.runtime, request.body) : unavailable(reply, request.params.botId);
    });

    routes.post<{ Params: { botId: string }; Body: { chatId: number; action: 'open' | 'close'; topicId?: number | null } }>('/internal/bots/:botId/group-state', async (request, reply) => {
      const bot = bots.get(request.params.botId);
      if (bot?.kind !== 'guardaoi') return unavailable(reply, request.params.botId);
      await setGroupStateFromPanel(bot.telegraf.telegram, bot.runtime, request.body.chatId, request.body.action, request.body.topicId ?? null);
      return { ok: true };
    });

    routes.post<{ Body: { ticket: Ticket } }>('/internal/tickets/close', async (request, reply) => {
      const bot = bots.owner('guardaoi', request.body.ticket.botId);
      if (!bot) return unavailable(reply, 'de moderação');
      await closeTicketFromPanel(bot.telegraf.telegram, bot.runtime, request.body.ticket);
      return { ok: true };
    });

    routes.post<{ Body: { botId: string; invites: { chatId: number; link: string }[] } }>('/internal/tickets/revoke-invites', async (request, reply) => {
      const bot = bots.owner('guardaoi', request.body.botId);
      return bot ? revokeLinks(bot.telegraf.telegram, request.body.invites) : unavailable(reply, 'de moderação');
    });

    routes.post<{ Body: { ticket: Ticket; text: string; author: string } }>('/internal/tickets/reply', async (request, reply) => {
      const bot = bots.owner('guardaoi', request.body.ticket.botId);
      if (!bot) return unavailable(reply, 'de moderação');
      await replyTicketFromPanel(bot.telegraf.telegram, request.body.ticket, request.body.text, request.body.author);
      return { ok: true };
    });

    const withRaffleBot = (path: string, run: (bot: RunningBot, body: any) => Promise<unknown>) => routes.post(path, async (request, reply) => {
      const bot = bots.owner('sorteio', (request.body as { giveaway?: Giveaway }).giveaway?.botId);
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
      await revokeSubscription(bot.runtime, subscriptionId, telegramUserId);
      return { ok: true };
    });
    withRaffleBot('/internal/subscriptions/apply', async (bot, { telegramUserId, notify, isFromSite }: { telegramUserId: number; notify?: boolean; isFromSite?: boolean }) => {
      // O título pode falhar em algum grupo; o aviso do pagamento sai mesmo assim, sem a API esperar por ele.
      if (notify) runInBackground(`avisar da assinatura de ${telegramUserId}`, () => notifyFromPanel(bot, telegramUserId, isFromSite));
      await syncClubMember(telegramUserId);
      return { ok: true };
    });
    withRaffleBot('/internal/subscriptions/sync', () => syncAllClub({ removeFormer: true }));

    // Integração Mercado Pago (alerta no grupo de atendimento + opções no privado via SorteioFnbrBot)
    routes.post<{ Body: MercadoPagoNotifyPayload }>('/internal/mercado-pago/notify', async (request, reply) => {
      const sorteioBot = bots.owner('sorteio');
      if (!sorteioBot) return unavailable(reply, 'de sorteios');
      const guardaoiBot = bots.owner('guardaoi');
      return notifyMercadoPagoPix(sorteioBot, guardaoiBot, request.body);
    });
    routes.post<{ Body: MercadoPagoUnmatchedPayload }>('/internal/mercado-pago/unmatched', async (request) => {
      return notifyMercadoPagoUnmatched(bots.owner('guardaoi'), bots.owner('sorteio'), request.body);
    });

    // Cargos do Clubinho: envolvem vários bots e muitas chamadas, por isso a API não espera o fim.
    routes.post<{ Body: { chatId: number } }>('/internal/club/sync-group', async ({ body }) => {
      runInBackground(`passar os cargos do Clubinho em ${body.chatId}`, () => syncClubGroup(body.chatId));
      return { ok: true };
    });
    routes.post<{ Body: { telegramUserId: number; groupName: string | null } }>('/internal/members/unbanned', async ({ body }) => {
      runInBackground(`conferir o cargo de ${body.telegramUserId}`, () => syncClubMember(body.telegramUserId));
      return { isNotified: await notifyUnbanned(body.telegramUserId, body.groupName) };
    });
    routes.post<{ Body: { telegramUserId: number } }>('/internal/club/sync-member', async ({ body }) => {
      runInBackground(`conferir o cargo de ${body.telegramUserId}`, () => syncClubMember(body.telegramUserId));
      return { ok: true };
    });
  });
}
