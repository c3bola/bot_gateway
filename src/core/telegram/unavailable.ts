import { Telegraf } from 'telegraf';
import { BotRuntime } from '../api/runtime';
import { once } from '../cache';
import type { BotRuntimeStatus } from '../running';
import { replyOnlyToSender } from './ephemeral';
import { messageOf, parseCommand, threadOf, toChat, toUser } from './message';
import { replyToCommand } from './replies';
import { renderTemplate, sendTemplate, stripTags } from './templates';

/** Recusas que vêm da pessoa ou do lugar, mas de um comando que é mesmo deste bot. */
const OWN_COMMAND = ['ok', 'private_only', 'club_only'];
const MAX_ALERT = 200;

/**
 * Em manutenção ou desligado, responde com a mensagem do painel a quem usa um comando, um botão ou o privado. Em manutenção, quem administra
 * o bot continua usando e o que não é pedido (moderação, entradas) segue normal; desligado, o resto é ignorado. Vem antes dos comandos.
 */
export function registerUnavailable(bot: Telegraf, runtime: BotRuntime, statusOf: () => BotRuntimeStatus): void {
  bot.use(async (ctx, next) => {
    const status = statusOf();
    if (status === 'online') return next();
    const ignore = () => status === 'maintenance' ? next() : undefined;
    const { from, chat } = ctx;
    if (!from || from.is_bot) return ignore();
    const message = messageOf(ctx);
    const command = parseCommand(message?.text, ctx.me);
    const isPrivate = chat?.type === 'private';
    if (!ctx.callbackQuery && !command && !(isPrivate && message)) return ignore();

    const user = toUser(from);
    const community = chat && toChat(chat);
    const context = await runtime.context(user, community);
    if (context.userStatus !== 'active') return;
    // Sem mensagem: administra o bot, está num grupo em que ele não atua ou a API já o considera no ar.
    if (!context.unavailableMessage) return context.isEnabled ? next() : ignore();
    const { html, buttons } = renderTemplate(context.unavailableMessage, {});
    if (ctx.callbackQuery) return void await ctx.answerCbQuery(stripTags(html).slice(0, MAX_ALERT), { show_alert: true });
    if (!chat || !message) return;
    if (!isPrivate) {
      // Num grupo com vários bots, só responde pelo que é dele.
      const access = (await runtime.context(user, community, command!.name, command!.isAddressed)).command;
      if (!access || !OWN_COMMAND.includes(access.reason)) return ignore();
    }
    if (!await once(`unavailable:${runtime.botId}:${chat.id}:${from.id}`, 20)) return;
    replyToCommand(ctx);
    replyOnlyToSender(ctx);
    await sendTemplate(ctx.telegram, chat.id, { html, buttons }, { replyTo: message.message_id, threadId: threadOf(message) });
  });
}
