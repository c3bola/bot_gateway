import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Telegraf } from 'telegraf';
import type { Update } from 'telegraf/types';
import { setupFortme } from '../bots/fortme';
import { setupGuardaoi } from '../bots/guardaoi/guardaoi.entry';
import { setupSorteio } from '../bots/sorteio/sorteio.entry';
import { config } from '../config/env';
import { BotRuntime } from './api/runtime';
import { scheduler } from './ConcurrencyScheduler';
import { IdempotencyManager } from './IdempotencyManager';
import { sameSecret } from './internalAuth';
import { Schedule } from './jobs/schedule';
import { botRepository } from './repositories/BotRepository';
import { registerLifecycle } from './telegram/lifecycle';
import { reportError } from './telegram/logs';

export type BotKind = 'fortme' | 'guardaoi' | 'sorteio';
export type BotRuntimeStatus = 'online' | 'maintenance' | 'offline';
export interface RunningBot { id: string; kind: BotKind; telegraf: Telegraf; runtime: BotRuntime; status: BotRuntimeStatus }

const KIND_BY_CATEGORY: Record<string, BotKind> = { 'Engajamento': 'fortme', 'Moderação': 'guardaoi', 'Sorteios': 'sorteio' };
/** O IO Guard é o ambiente de testes do GuardaOi, com dados e comandos próprios. */
const KIND_BY_ID: Record<string, BotKind> = { ioguard: 'guardaoi' };
const SETUP: Record<BotKind, (bot: Telegraf, runtime: BotRuntime) => Schedule[]> = { fortme: setupFortme, guardaoi: setupGuardaoi, sorteio: setupSorteio };

export class BotRegistry {
  private readonly bots = new Map<string, RunningBot>();
  private readonly schedules: Schedule[] = [];

  get(botId: string): RunningBot | undefined {
    return this.bots.get(botId);
  }

  all(): RunningBot[] {
    return [...this.bots.values()];
  }

  ofKind(kind: BotKind): RunningBot[] {
    return [...this.bots.values()].filter((bot) => bot.kind === kind && bot.status !== 'offline');
  }

  setStatus(botId: string, status: BotRuntimeStatus): void {
    const bot = this.bots.get(botId);
    if (bot) {
      bot.status = status;
      console.log(`[BotRegistry] Status em memória de ${botId} atualizado para "${status}".`);
    }
  }

  async loadAndConfigureRoutes(fastify: FastifyInstance): Promise<void> {
    for (const { id_bot, bot_token, category } of await botRepository.getActiveBots()) {
      const kind = KIND_BY_ID[id_bot] ?? KIND_BY_CATEGORY[category];
      if (!kind) {
        console.warn(`[BotRegistry] ${id_bot} ignorado: a categoria "${category}" ainda não tem bot no gateway.`);
        continue;
      }
      this.add(fastify, id_bot, bot_token, kind);
    }
  }

  async stop(): Promise<void> {
    await Promise.all(this.schedules.map((schedule) => schedule.stop()));
  }

  private add(fastify: FastifyInstance, id: string, token: string, kind: BotKind): void {
    const telegraf = new Telegraf(token, { telegram: { apiRoot: config.TELEGRAM_API_ROOT, webhookReply: false } });
    const runtime = new BotRuntime(id);
    telegraf.catch((error, ctx) => reportError(telegraf, runtime, error, { updateType: ctx.updateType, chatId: ctx.chat?.id, userId: ctx.from?.id }));
    registerLifecycle(telegraf, runtime);
    this.schedules.push(...SETUP[kind](telegraf, runtime));
    this.bots.set(id, { id, kind, telegraf, runtime, status: 'online' });

    fastify.post(`/webhook/${id}`, async (request: FastifyRequest<{ Body: Update }>, reply: FastifyReply) => {
      if (config.TELEGRAM_WEBHOOK_SECRET
        && !sameSecret(String(request.headers['x-telegram-bot-api-secret-token'] ?? ''), config.TELEGRAM_WEBHOOK_SECRET)) {
        return reply.status(401).send({ ok: false });
      }
      if (this.bots.get(id)?.status === 'offline') return { ok: true, note: 'bot_offline' };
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
    console.log(`[BotRegistry] /webhook/${id} ativo (${kind}).`);
  }
}
