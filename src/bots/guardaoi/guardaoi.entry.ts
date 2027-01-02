import { Context, Telegraf } from 'telegraf';
import type { User } from 'telegraf/types';
import { BotRuntime } from '../../core/api/runtime';
import { Community } from '../../core/api/types';
import { once } from '../../core/cache';
import { Schedule } from '../../core/jobs/schedule';
import { guardClubEntry } from '../../core/telegram/clubGuard';
import { registerCommands } from '../../core/telegram/commands';
import { esc, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { deleteQuietly, groupIdOf, IncomingMessage, messageOf, replyHtml, toUser } from '../../core/telegram/message';
import { adminCallCommands, registerAdminCallButtons } from './admin-call';
import { registerBanVoteButtons, requestBanVote } from './ban-votes';
import { emojiCommands } from './emojis';
import { answerExtra, extraCommands } from './extras';
import { filterMessage, scheduleMediaRemoval } from './filters';
import { groupCommands, registerCommandMenu } from './groups.commands';
import { moderationCommands, registerModerationButtons } from './moderation.commands';
import { GroupMetrics } from './metrics';
import { nightModeCommands } from './nightmode';
import { isMember } from './permissions';
import { handleGroupPromotion, handlePrivatePromotion, promotionCommands, registerPromotionButtons } from './promotions';
import { onRulesChannelJoin, registerRulesButton, rulesCommands } from './rules';
import { guardaoiSchedules } from './schedules';
import { admitToSupport, isSupportChat, leftSupport, recordSupportMessage, registerSupportButtons, relayFromStaff, relayFromUser, supportCommands } from './support';
import { handleJoin, handleLeave, registerWelcomeButtons } from './welcome';

/** Conta usada pelo Telegram para repassar posts do canal vinculado. */
const TELEGRAM_SERVICE_ID = 777000;

export function setupGuardaoi(bot: Telegraf, runtime: BotRuntime): Schedule[] {
  registerCommands(bot, runtime, {
    ...moderationCommands(runtime), ...nightModeCommands(runtime), ...supportCommands(runtime), ...promotionCommands(runtime),
    ...extraCommands(runtime), ...rulesCommands(runtime), ...groupCommands(runtime), ...adminCallCommands(runtime), ...emojiCommands(runtime),
  }, {
    // O grupo de atendimento não precisa estar entre os moderados.
    allowedWhileDisabled: ['myid', 'link', 'fecharticket'],
    sensitive: ['atendimento'],
    onAdminOnly: async (ctx, call) => {
      // Para a equipe, /ban pune na hora. Para um assinante, só abre uma votação, e apenas onde ela foi ligada.
      const chatId = groupIdOf(ctx);
      if (call.name === 'ban' && chatId && call.context.isSubscriber) {
        const group = await runtime.community(chatId);
        if (group?.config.banVote.status) return requestBanVote(ctx, runtime, group, call.message);
      }
      await replyHtml(ctx, '🚫 <b>ACESSO NEGADO, JOGADOR!</b>\n\nEste comando é exclusivo dos administradores.');
      await sendLog(ctx.telegram, runtime, 'erro',
        `#ALERTA 🚨 <b>Tentativa sem permissão</b>\n\n<b>👤 Usuário:</b> ${mentionUser(toUser(ctx.from!))}\n<b>🆔 ID:</b> ${runtime.userTag(ctx.from!.id, groupIdOf(ctx))}\n<b>⌨️ Comando:</b> /${call.name}\n<b>💬 Local:</b> ${esc(call.context.communityName ?? 'Privado')}`,
        undefined, { outcome: 'failed', chatId: groupIdOf(ctx), actorId: ctx.from!.id });
    },
  });
  registerModerationButtons(bot, runtime);
  registerRulesButton(bot, runtime);
  registerSupportButtons(bot, runtime);
  registerWelcomeButtons(bot, runtime);
  registerPromotionButtons(bot, runtime);
  registerBanVoteButtons(bot, runtime);
  registerAdminCallButtons(bot, runtime);
  registerCommandMenu(bot, runtime);

  // Uma cópia pode estar no mesmo grupo: só o original conta, para nada valer em dobro.
  const metrics = runtime.isCopy ? null : new GroupMetrics(runtime);

  bot.on('chat_member', async (ctx) => {
    const { chat, old_chat_member: before, new_chat_member: after } = ctx.chatMember;
    const was = isMember(before.status) && !(before.status === 'restricted' && !before.is_member);
    const is = isMember(after.status) && !(after.status === 'restricted' && !after.is_member);
    if (was === is || after.user.is_bot) return;
    const user = toUser(after.user);
    if ((await runtime.channel('rules'))?.chatId === chat.id) {
      if (is) await onRulesChannelJoin(ctx.telegram, runtime, chat.id, user);
      return;
    }
    if (await isSupportChat(runtime, chat.id)) {
      if (is) await admitOnce(ctx, runtime, chat.id, after.user);
      else await leftSupport(runtime, chat.id, user.id);
      return;
    }
    const group = await runtime.community(chat.id);
    if (!group) return;
    const at = new Date(ctx.chatMember.date * 1000);
    if (is) metrics?.joined(chat.id, at);
    else metrics?.left(chat.id, at);
    if (is) await joinOnce(ctx, runtime, group, after.user);
    else await handleLeave(ctx.telegram, runtime, group, user, after.status === 'kicked');
  });

  bot.on('message', async (ctx) => {
    const message = messageOf(ctx)!;
    if (ctx.chat.type === 'private') return handlePrivate(ctx, runtime, message);
    // Quem entra por uma comunidade do Telegram gera outro aviso, sem `new_chat_members`: a pessoa é quem assina a mensagem.
    const joined = message.new_chat_members ?? (message.community_chat_joined && message.from ? [message.from] : null);
    if (await isSupportChat(runtime, ctx.chat.id)) {
      if (message.left_chat_member) return leftSupport(runtime, ctx.chat.id, message.left_chat_member.id);
      if (!joined) {
        await recordSupportMessage(runtime, message);
        return relayFromStaff(ctx, runtime, message);
      }
      for (const user of joined) if (!user.is_bot) await admitOnce(ctx, runtime, ctx.chat.id, user);
      return;
    }
    const group = await runtime.community(ctx.chat.id);
    if (!group) return;
    if (joined) {
      if (group.config.welcome.deleteNative) await deleteQuietly(ctx.telegram, group.chatId, message.message_id);
      for (const user of joined) if (!user.is_bot) await joinOnce(ctx, runtime, group, user);
      return;
    }
    if (message.left_chat_member) return deleteQuietly(ctx.telegram, group.chatId, message.message_id);
    await handleGroupMessage(ctx, runtime, group, message, metrics);
  });

  return [...guardaoiSchedules(bot, runtime), ...(metrics ? [metrics.schedule(`métricas de ${runtime.botId}`)] : [])];
}

const isLogChat = async (runtime: BotRuntime, chatId: number): Promise<boolean> =>
  (await runtime.channels()).some((channel) => channel.purpose.startsWith('log') && channel.chatId === chatId);

const admitOnce = async (ctx: Context, runtime: BotRuntime, chatId: number, user: User): Promise<void> => {
  if (await once(`join:${runtime.botId}:${chatId}:${user.id}`, 20)) await admitToSupport(ctx.telegram, runtime, chatId, toUser(user));
};

/** A entrada chega como mensagem de serviço e como `chat_member`; só a primeira conta. */
async function joinOnce(ctx: Context, runtime: BotRuntime, group: Community, user: User): Promise<void> {
  if (!await guardClubEntry(runtime, group, toUser(user))) return;
  if (!await once(`join:${runtime.botId}:${group.chatId}:${user.id}`, 20)) return;
  await handleJoin(ctx.telegram, runtime, group, toUser(user));
}

async function handlePrivate(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<void> {
  if (message.text?.startsWith('/')) return;
  if (await handlePrivatePromotion(ctx, runtime, message)) return;
  await relayFromUser(ctx, runtime, message);
}

async function handleGroupMessage(ctx: Context, runtime: BotRuntime, group: Community, message: IncomingMessage, metrics: GroupMetrics | null): Promise<void> {
  // Posts do canal vinculado e administradores anônimos falam em nome de um chat, não de uma pessoa.
  if (!message.from || message.from.id === TELEGRAM_SERVICE_ID || message.from.is_bot || message.sender_chat) return;
  if (await filterMessage(ctx, runtime, group, message)) return;
  // O que o filtro apagou e os comandos não são conversa; o grupo de logs é da equipe.
  if (metrics && !message.text?.startsWith('/') && !(await isLogChat(runtime, group.chatId))) metrics.message(group.chatId, toUser(message.from), new Date(message.date * 1000));
  await scheduleMediaRemoval(runtime, group, message);
  await handleGroupPromotion(ctx, runtime, group, message);
  await answerExtra(ctx, runtime, group, message);
}
