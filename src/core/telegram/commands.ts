import { Context, Telegraf } from 'telegraf';
import { ApiError } from '../api/client';
import { BotRuntime } from '../api/runtime';
import { BotContext, CommandAccess } from '../api/types';
import { once } from '../cache';
import { answerCustomCommand } from './customCommands';
import { replyOnlyToSender } from './ephemeral';
import { isExpiredQuery, IncomingMessage, keyboard, messageOf, parseCommand, privateLink, replyHtml, threadOf, toChat, toUser } from './message';
import { replyToCommand } from './replies';
import { renderTemplate, sendTemplate } from './templates';

export interface CommandCall {
  /** Gatilho cadastrado, sem a barra, mesmo quando a pessoa usou um apelido. */
  name: string;
  /** O que a pessoa digitou: `/start` e `/commands` são apelidos de `/help`, mas respondem de outro jeito. */
  invoked: string;
  args: string;
  message: IncomingMessage;
  context: BotContext;
  access: CommandAccess;
}
export type CommandHandler = (ctx: Context, call: CommandCall) => Promise<unknown>;

interface Options {
  /** Comandos que funcionam em grupos onde o bot ainda está desligado. */
  allowedWhileDisabled?: string[];
  /** Respostas com dados da pessoa: nunca aparecem para o grupo quando o painel as deixou efêmeras, nem se o Telegram recusar. */
  sensitive?: string[];
  onAdminOnly?: (ctx: Context, call: CommandCall) => Promise<unknown>;
}

const PRIVATE_ONLY = '💬 Este comando só funciona no meu privado.';
const CLUB_ONLY = '⭐ Este comando é exclusivo para membros do Clubinho.';

/** A API decide se o comando existe, está ligado e pode ser usado por esta pessoa; aqui só se executa. */
export function registerCommands(bot: Telegraf, runtime: BotRuntime, handlers: Record<string, CommandHandler>, options: Options = {}): void {
  bot.use(async (ctx, next) => {
    const message = messageOf(ctx);
    const command = ctx.from && !ctx.from.is_bot ? parseCommand(message?.text, ctx.me) : null;
    if (!command || !message) return next();
    try {
      const context = await runtime.context(toUser(ctx.from!), toChat(ctx.chat!), command.name, command.isAddressed);
      const access = context.command!;
      const name = access.trigger.slice(1);
      // Sem o @, um comando que outro bot do grupo também tem é tratado como mensagem comum.
      ctx.state.isForAnotherBot = access.reason === 'not_addressed';
      if (['unknown', 'not_addressed'].includes(access.reason) || (!handlers[name] && !access.isCustom)) return await next();
      replyToCommand(ctx);
      // O painel escolhe quem vê a resposta. Recusas são sempre pessoais, e também o comando criado no painel que disputa o nome com outro bot.
      // O que é do grupo, como uma punição, sai por `announceHtml` e continua público.
      const isPublic = access.allowed && !access.isEphemeral && !(access.isCustom && access.isShared);
      if (!isPublic) replyOnlyToSender(ctx, options.sensitive?.includes(name));
      if (context.userStatus !== 'active' || (!context.isEnabled && !options.allowedWhileDisabled?.includes(name))) return;
      const call: CommandCall = { name, invoked: command.name, args: command.args, message, context, access };
      if (access.allowed) await (access.isCustom ? answerCustomCommand(ctx, runtime, message, context, access) : handlers[name](ctx, call));
      else if (access.reason === 'club_only') await replyHtml(ctx, CLUB_ONLY);
      else if (access.reason === 'admin_only') await options.onAdminOnly?.(ctx, call);
      else if (access.reason === 'private_only') await replyHtml(ctx, PRIVATE_ONLY, keyboard([[{ text: '💬 Abrir privado', url: privateLink(ctx) }]]));
      else if (access.blockMessage) await replyBlocked(ctx, runtime, call);
    } catch (error) {
      replyOnlyToSender(ctx);
      await replyWithError(ctx, error);
    }
  });
}

/** Aviso do grupo bloqueado. Repetir o comando em seguida não repete o aviso. */
async function replyBlocked(ctx: Context, runtime: BotRuntime, { name, message, access }: CommandCall): Promise<void> {
  if (!await once(`blocked:${runtime.botId}:${message.chat.id}:${ctx.from!.id}:${name}`, 20)) return;
  const { html, buttons } = renderTemplate(access.blockMessage!, {});
  await sendTemplate(ctx.telegram, message.chat.id, { html, buttons }, { replyTo: message.message_id, threadId: threadOf(message) });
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

/** Ação que vale em outro grupo: a permissão é a do comando equivalente, no grupo de origem. */
export interface OriginAccess { command: string; chatId: (match: RegExpExecArray) => number | undefined }

/** Botões: `admin` confere o papel da pessoa na API antes de executar. Quem perdeu o papel não usa um botão antigo. */
export function registerAction(
  bot: Telegraf, runtime: BotRuntime, pattern: RegExp, access: 'admin' | 'community' | OriginAccess, handler: ActionHandler,
): void {
  bot.action(pattern, async (ctx) => {
    try {
      const context = await runtime.context(toUser(ctx.from), ctx.chat ? toChat(ctx.chat) : undefined);
      if (context.userStatus !== 'active') return;
      const isDenied = typeof access === 'object'
        ? !(await runtime.authorize(ctx.from.id, access.chatId(ctx.match), access.command)).allowed : access === 'admin' && !context.role;
      if (isDenied) return void await ctx.answerCbQuery('⛔ Você não tem permissão para usar este botão.', { show_alert: true });
      await handler(ctx, ctx.match, context);
      await ctx.answerCbQuery().catch(() => undefined);
    } catch (error) {
      await replyWithError(ctx, error);
    }
  });
}

/** Resposta a um botão que passou do prazo, por um bot que reiniciou ou uma API lenta: a pessoa só não vê o aviso, e o resto da ação continua. */
export function toleratesLateAnswers(bot: Telegraf): void {
  bot.on('callback_query', (ctx, next) => {
    const answer = ctx.answerCbQuery.bind(ctx);
    ctx.answerCbQuery = (...args) => answer(...args).catch((error: unknown) => {
      if (!isExpiredQuery(error)) throw error;
      return true;
    });
    return next();
  });
}
