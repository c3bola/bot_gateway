import { Telegraf } from 'telegraf';
import { BotRuntime } from './api/runtime';

export type BotKind = 'fortme' | 'guardaoi' | 'sorteio' | 'fortcards' | 'lojarl' | 'lojafortnite';
export type BotRuntimeStatus = 'online' | 'maintenance' | 'offline';
export interface RunningBot { id: string; kind: BotKind; telegraf: Telegraf; runtime: BotRuntime; status: BotRuntimeStatus }

/** Bots em operação neste processo. Os cargos do Clubinho envolvem mais de um: quem promoveu é o único que consegue despromover. */
export const runningBots = new Map<string, RunningBot>();

export const activeBots = (): RunningBot[] => [...runningBots.values()].filter((bot) => bot.status !== 'offline');
