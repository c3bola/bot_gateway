import { BotRuntime } from '../../core/api/runtime';
import { applyTitle, CLUB_TITLE, MAX_TITLE, titleSummary } from '../../core/telegram/clubTitle';
import { CommandHandler } from '../../core/telegram/commands';
import { helpText } from '../../core/telegram/help';
import { esc, formatDate, fullName, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { groupIdOf, replyHtml, requirePrivate, toUser } from '../../core/telegram/message';
import { requireGroup } from './groups';

export function groupCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    help: async (ctx, { context }) => {
      const chatId = groupIdOf(ctx);
      const canVote = chatId && context.isSubscriber && !context.role && (await runtime.community(chatId))?.config.banVote.status;
      await replyHtml(ctx, await helpText(runtime, context.role, chatId)
        + (canVote ? '\n\n🗳️ <b>VOTAÇÃO DO CLUBINHO</b>\nResponda a uma mensagem com /ban para pedir que o Clubinho vote o banimento da pessoa.' : ''));
    },

    myid: async (ctx) => {
      const user = toUser(ctx.from!);
      await replyHtml(ctx, `👤 <b>Suas Informações</b>\n\n<b>Nome:</b> ${esc(fullName(user))}\n<b>Username:</b> ${user.username ? `@${user.username}` : 'não possui'}\n<b>ID:</b> <code>${user.id}</code>`);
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
        const member = (await runtime.subscribers()).find((item) => item.telegramId === userId);
        return replyHtml(ctx, `⭐ <b>Informações do Clubinho</b>\n\n<b>🏷️ Cargo atual:</b> ${esc(member?.customTag ?? CLUB_TITLE)}\n<b>📅 Válido até:</b> ${member ? formatDate(member.expiresAt) : '-'}\n\n<b>💡 Para alterar:</b>\n<code>/tag novo_cargo</code>\n\n<b>⚠️ Limite:</b> ${MAX_TITLE} caracteres`);
      }
      if (args.length > MAX_TITLE) return replyHtml(ctx, `❌ <b>Cargo muito longo!</b>\n\nO Telegram permite no máximo <b>${MAX_TITLE} caracteres</b>; o seu tem ${args.length}.`);
      await runtime.saveClubTag(userId, args);
      const result = await applyTitle(ctx.telegram, (await runtime.groups()).filter((group) => !group.isVip), userId, args);
      await sendLog(ctx.telegram, runtime, 'clubinho', `#CLUBINHO 🏷️ <b>Cargo Atualizado</b>\n\n<b>👤 Usuário:</b> ${mentionUser(toUser(ctx.from!))}\n<b>🆔 ID:</b> <code>${userId}</code>\n<b>🏷️ Cargo novo:</b> ${esc(args)}\n\n${titleSummary(result)}`);
      await replyHtml(ctx, `✅ <b>Cargo Atualizado!</b>\n\n<b>🏷️ Novo Cargo:</b> ${esc(args)}\n\n${titleSummary(result)}`);
    },
  };
}
