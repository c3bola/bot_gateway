import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Telegraf } from 'telegraf';
import type { Update } from 'telegraf/types';
import { setupFortcards } from '../bots/fortcards/fortcards.entry';
import { setupFortme } from '../bots/fortme';
import { setupGuardaoi } from '../bots/guardaoi/guardaoi.entry';
import { setupLojafortnite } from '../bots/lojafortnite/lojafortnite.entry';
import { setupLojarl } from '../bots/lojarl/lojarl.entry';
import { setupSorteio } from '../bots/sorteio/sorteio.entry';
import { config } from '../config/env';
import { registerActor } from './actor';
import { BotRuntime } from './api/runtime';
import { scheduler } from './ConcurrencyScheduler';
import { IdempotencyManager } from './IdempotencyManager';
import { sameSecret } from './internalAuth';
import { onlyWhile, Schedule } from './jobs/schedule';
import { ActiveBot, botRepository } from './repositories/BotRepository';
import { BotKind, BotRuntimeStatus, runningBots, RunningBot } from './running';
import { registerTopics } from './telegram/topics';
import { registerBlockedChats } from './telegram/blockedChats';
import { toleratesLateAnswers } from './telegram/commands';
import { registerLifecycle } from './telegram/lifecycle';
import { reportError } from './telegram/logs';
import { presenceSchedules } from './telegram/presence';
import { registerUnavailable } from './telegram/unavailable';
import { registerWebhook } from './telegram/webhook';

const KIND_BY_CATEGORY: Record<string, BotKind> = { 'Engajamento': 'fortme', 'Moderação': 'guardaoi', 'Sorteios': 'sorteio', 'Coleção de Cards': 'fortcards', 'Loja Rocket League': 'lojarl', 'Loja Fortnite': 'lojafortnite' };
/** O IO Guard é o ambiente de testes do GuardaOi, com dados e comandos próprios. */
const KIND_BY_ID: Record<string, BotKind> = { ioguard: 'guardaoi' };
const SETUP: Record<BotKind, (bot: Telegraf, runtime: BotRuntime) => Schedule[]> = { fortme: setupFortme, guardaoi: setupGuardaoi, sorteio: setupSorteio, fortcards: setupFortcards, lojarl: setupLojarl, lojafortnite: setupLojafortnite };

const kindOf = ({ id_bot, category, fk_id_source_bot }: ActiveBot): BotKind | undefined => KIND_BY_ID[fk_id_source_bot ?? id_bot] ?? KIND_BY_CATEGORY[category];

export class BotRegistry {
  private readonly bots = runningBots;
  private readonly schedules = new Map<string, Schedule[]>();

  get(botId: string): RunningBot | undefined {
    return this.bots.get(botId);
  }

  all(): RunningBot[] {
    return [...this.bots.values()];
  }

  /** Originais primeiro: uma cópia só assume o que foi aberto por ela. */
  ofKind(kind: BotKind): RunningBot[] {
    return [...this.bots.values()].filter((bot) => bot.kind === kind && bot.status !== 'offline')
      .sort((a, b) => Number(a.runtime.isCopy) - Number(b.runtime.isCopy));
  }

  /** Bot que abriu o atendimento ou publicou o sorteio; sem registro, o original daquele tipo. */
  owner(kind: BotKind, botId?: string | null): RunningBot | undefined {
    const bot = botId ? this.bots.get(botId) : undefined;
    return bot?.kind === kind && bot.status !== 'offline' ? bot : this.ofKind(kind)[0];
  }

  /** Liga um bot sem reiniciar o gateway. Só entra em operação se o Telegram aceitar o webhook. */
  async start(id: string): Promise<void> {
    const record = await botRepository.find(id);
    const kind = record && kindOf(record);
    if (!record || !kind) throw new Error('Este bot não tem implementação no gateway.');
    await registerWebhook(id, record.bot_token);
    const current = this.bots.get(id);
    if (current && current.status !== 'offline' && current.telegraf.telegram.token === record.bot_token) return this.setStatus(id, 'online');
    // Estava desligado ou trocou de token: começa do zero, com as rotinas e a conferência dos grupos.
    await Promise.all((this.schedules.get(id) ?? []).map((schedule) => schedule.stop()));
    this.add({ ...record, status: 'online' }, kind);
  }

  setStatus(botId: string, status: BotRuntimeStatus): void {
    const bot = this.bots.get(botId);
    if (bot) {
      bot.status = status;
      console.log(`[BotRegistry] Status em memória de ${botId} atualizado para "${status}".`);
    }
  }

  async loadAndConfigureRoutes(fastify: FastifyInstance): Promise<void> {
    for (const record of await botRepository.getActiveBots()) {
      const kind = kindOf(record);
      if (!kind) {
        console.warn(`[BotRegistry] ${record.id_bot} ignorado: a categoria "${record.category}" ainda não tem bot no gateway.`);
        continue;
      }
      this.add(record, kind);
    }
    this.registerRoute(fastify);
  }

  async stop(): Promise<void> {
    await Promise.all([...this.schedules.values()].flat().map((schedule) => schedule.stop()));
  }

  private add({ id_bot: id, bot_token: token, fk_id_source_bot: source, status }: ActiveBot, kind: BotKind): void {
    const telegraf = new Telegraf(token, { telegram: { apiRoot: config.TELEGRAM_API_ROOT, webhookReply: false } });
    const runtime = new BotRuntime(id, Boolean(source));
    telegraf.catch((error, ctx) => reportError(telegraf, runtime, error, { updateType: ctx.updateType, chatId: ctx.chat?.id, userId: ctx.from?.id }));
    registerActor(telegraf);
    toleratesLateAnswers(telegraf);
    registerBlockedChats(telegraf, runtime);
    registerTopics(telegraf, runtime);
    registerLifecycle(telegraf, runtime);
    const bot: RunningBot = { id, kind, telegraf, runtime, status };
    registerUnavailable(telegraf, runtime, () => bot.status);
    // Desligado, o bot só avisa: não publica, não confere grupos nem executa rotinas.
    this.schedules.set(id, onlyWhile(() => bot.status !== 'offline', () => [...SETUP[kind](telegraf, runtime), ...presenceSchedules(telegraf.telegram, runtime)]));
    this.bots.set(id, bot);

    console.log(`[BotRegistry] /webhook/${id} ativo (${kind}, ${status}).`);
  }

  /** Uma rota só para todos os bots: os que entram depois da inicialização também são atendidos. */
  private registerRoute(fastify: FastifyInstance): void {
    fastify.post('/webhook/:botId', async (request: FastifyRequest<{ Params: { botId: string }; Body: Update }>, reply: FastifyReply) => {
      if (config.TELEGRAM_WEBHOOK_SECRET
        && !sameSecret(String(request.headers['x-telegram-bot-api-secret-token'] ?? ''), config.TELEGRAM_WEBHOOK_SECRET)) {
        return reply.status(401).send({ ok: false });
      }
      const bot = this.bots.get(request.params.botId);
      if (!bot) return reply.status(404).send({ ok: false });
      const { id, telegraf } = bot;
      const update = request.body;
      if (!scheduler.hasCapacity(id)) {
        console.warn(`[BotRegistry] Sobrecarga: fila cheia para ${id}, pedindo retry ao Telegram.`);
        return reply.status(503).send({ ok: false, note: 'overloaded' });
      }
      if (update?.update_id && !await IdempotencyManager.isNewUpdate(id, update.update_id)) return { ok: true, note: 'duplicate_ignored' };
      if (!scheduler.schedule(id, () => telegraf.handleUpdate(update))) {
        console.warn(`[BotRegistry] Sobrecarga ao enfileirar update para ${id}.`);
        return reply.status(503).send({ ok: false, note: 'overloaded' });
      }
      // 200 imediato: o Telegram reenviaria o update enquanto o bot trabalha.
      return { ok: true };
    });
  }
}
