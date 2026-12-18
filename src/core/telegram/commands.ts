import { Context, Telegraf } from 'telegraf';
import { ApiError } from '../api/client';
import { BotRuntime } from '../api/runtime';
import { BotContext, CommandAccess } from '../api/types';
import { answerCustomCommand } from './customCommands';
import { IncomingMessage, messageOf, parseCommand, replyHtml, toChat, toUser } from './message';

export interface CommandCall {
  /** Gatilho cadastrado, sem a barra, mesmo quando a pessoa usou um apelido. */
  name: string;
  args: string;
  message: IncomingMessage;
  context: BotContext;
  access: CommandAccess;
}
export type CommandHandler = (ctx: Context, call: CommandCall) => Promise<unknown>;

interface Options {
  /** Comandos que funcionam em grupos onde o bot ainda está desligado. */
  allowedWhileDisabled?: string[];
  onAdminOnly?: (ctx: Context, call: CommandCall) => Promise<unknown>;
}

const CLUB_ONLY = '⭐ Este comando é exclusivo para membros do Clubinho.';

/** A API decide se o comando existe, está ligado e pode ser usado por esta pessoa; aqui só se executa. */
export function registerCommands(bot: Telegraf, runtime: BotRuntime, handlers: Record<string, CommandHandler>, options: Options = {}): void {
  bot.use(async (ctx, next) => {
    const message = messageOf(ctx);
    const command = ctx.from && !ctx.from.is_bot ? parseCommand(message?.text, ctx.me) : null;
    if (!command || !message) return next();
    try {
      const context = await runtime.context(toUser(ctx.from!), toChat(ctx.chat!), command.name);
      const access = context.command!;
      const name = access.trigger.slice(1);
      if (access.reason === 'unknown' || (!handlers[name] && !access.isCustom)) return await next();
      if (context.userStatus !== 'active' || (!context.isEnabled && !options.allowedWhileDisabled?.includes(name))) return;
      const call: CommandCall = { name, args: command.args, message, context, access };
      if (access.allowed) await (access.isCustom ? answerCustomCommand(ctx, message, context, access) : handlers[name](ctx, call));
      else if (access.reason === 'club_only') await replyHtml(ctx, CLUB_ONLY);
      else if (access.reason === 'admin_only') await options.onAdminOnly?.(ctx, call);
    } catch (error) {
      await replyWithError(ctx, error);
    }
  });
}

/** Mostra a mensagem da API quando ela foi escrita para o usuário; o resto vai para o log e vira texto genérico. */
export async function replyWithError(ctx: Context, error: unknown): Promise<void> {
  const text = describeError(error);
  await (ctx.callbackQuery ? ctx.answerCbQuery(text.slice(0, 200), { show_alert: true }) : replyHtml(ctx, text)).catch(() => undefined);
  if (!(error instanceof ApiError && error.isUserFacing)) throw error;
}

export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.isUserFacing) return `❌ ${error.message.replace(/&/g, '&amp;').replace(/</g, '&lt;')}`;
    if (error.status === 504) return '⏳ O sistema está demorando para responder. Tente novamente em instantes.';
  }
  return '❌ Não foi possível concluir. Tente novamente.';
}

export type ActionHandler = (ctx: Context, match: RegExpExecArray, context: BotContext) => Promise<unknown>;

/** Botões: `admin` confere o papel da pessoa na API antes de executar. */
export function registerAction(bot: Telegraf, runtime: BotRuntime, pattern: RegExp, access: 'admin' | 'community', handler: ActionHandler): void {
  bot.action(pattern, async (ctx) => {
    try {
      const context = await runtime.context(toUser(ctx.from), ctx.chat ? toChat(ctx.chat) : undefined);
      if (context.userStatus !== 'active') return;
      if (access === 'admin' && !context.role) return void await ctx.answerCbQuery('⛔ Apenas administradores podem usar este botão.', { show_alert: true });
      await handler(ctx, ctx.match, context);
      await ctx.answerCbQuery().catch(() => undefined);
    } catch (error) {
      await replyWithError(ctx, error);
    }
  });
}
