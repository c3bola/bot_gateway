import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { CLUB_TITLE, MAX_TITLE, syncClubMember, titleSummary, titleHolders } from '../../core/telegram/clubTitle';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { respond } from '../../core/telegram/customCommands';
import { CommandCategory, commandMenu, helpText } from '../../core/telegram/help';
import { esc, formatDate, fullName, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { editHtml, groupIdOf, replyHtml, requirePrivate, toUser } from '../../core/telegram/message';
import { requireGroup } from './groups';

/** Botões da central de comandos (`/commands`). A lista é montada de novo a cada toque, com o que a pessoa pode ver. */
export function registerCommandMenu(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^cmd_(menu|community|club|admin)$/, 'community', async (ctx, [, category], context) => {
    if (category === 'admin' && !context.role) return ctx.answerCbQuery('⛔ Estes comandos são da equipe.', { show_alert: true });
    const { html, markup } = await commandMenu(runtime, context.role, groupIdOf(ctx), category === 'menu' ? undefined : category as CommandCategory);
    await editHtml(ctx, html, markup);
  });
}

export function groupCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    help: async (ctx, { context, invoked }) => {
      if (invoked === 'start') return respond(ctx, runtime, 'help/start', {}, undefined, context);
      if (invoked === 'commands') {
        const { html, markup } = await commandMenu(runtime, context.role, groupIdOf(ctx));
        return replyHtml(ctx, html, markup);
      }
      const chatId = groupIdOf(ctx);
      const canVote = chatId && context.isSubscriber && !context.role && (await runtime.community(chatId))?.config.banVote.status;
      await respond(ctx, runtime, 'help', {
        commands: await helpText(runtime, context.role, chatId),
        vote: canVote ? '🗳️ <b>VOTAÇÃO DO CLUBINHO</b>\nResponda a uma mensagem com /ban para pedir que o Clubinho vote o banimento da pessoa.' : '',
      }, undefined, context);
    },

    myid: async (ctx, { context }) => {
      const user = toUser(ctx.from!);
      await respond(ctx, runtime, 'myid', { full_name: esc(fullName(user)), handle: user.username ? `@${user.username}` : 'não possui' }, undefined, context);
    },

    listtopics: async (ctx, { message }) => {
      const group = await requireGroup(ctx, runtime);
      if (!group) return;
      // Responder à mensagem de criação do tópico o inclui na lista, como no bot antigo.
      const created = message.reply_to_message && 'forum_topic_created' in message.reply_to_message
        ? message.reply_to_message.forum_topic_created as { name: string } : null;
      let { topics } = group.config;
      if (created && message.message_thread_id) {
        topics = [...topics.filter((topic) => topic.id !== message.message_thread_id), { id: message.message_thread_id, name: created.name, status: 'open' }];
        await runtime.updateCommunity(group.chatId, { config: { topics } });
      }
      await replyHtml(ctx, `📋 <b>Tópicos de ${esc(group.name)}</b>\n\n${topics.map((topic) => `${topic.status === 'open' ? '🟢' : '🔴'} ${esc(topic.name)} · <code>${topic.id}</code>`).join('\n') || '<i>Nenhum tópico registrado. Use este comando dentro de um tópico para incluí-lo.</i>'}`);
    },

    tag: async (ctx, { args, context }) => {
      if (!await requirePrivate(ctx)) return;
      const userId = ctx.from!.id;
      if (!context.isSubscriber) return replyHtml(ctx, '❌ <b>Você não está no Clubinho</b>\n\nA escolha do título é um benefício da assinatura.');
      if (!args) {
        const [member, rights] = await Promise.all([titleHolders().then((list) => list.find((item) => item.telegramId === userId)), runtime.clubRights(userId)]);
        return respond(ctx, runtime, 'tag', { title: esc(member?.customTag ?? CLUB_TITLE), expires: rights?.expiresAt ? `<b>📅 Válido até:</b> ${formatDate(rights.expiresAt)}` : '', limit: MAX_TITLE });
      }
      if (args.length > MAX_TITLE) return replyHtml(ctx, `❌ <b>Cargo muito longo!</b>\n\nO Telegram permite no máximo <b>${MAX_TITLE} caracteres</b>; o seu tem ${args.length}.`);
      await runtime.saveClubTag(userId, args);
      const result = await syncClubMember(userId);
      await sendLog(ctx.telegram, runtime, 'clubinho', `#CLUBINHO 🏷️ <b>Cargo Atualizado</b>\n\n<b>👤 Usuário:</b> ${mentionUser(toUser(ctx.from!))}\n<b>🆔 ID:</b> <code>${userId}</code>\n<b>🏷️ Cargo novo:</b> ${esc(args)}\n\n${titleSummary(result)}`);
      await respond(ctx, runtime, 'tag/done', { title: esc(args), result: titleSummary(result) });
    },
  };
}
