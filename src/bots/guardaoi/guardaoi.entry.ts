import { Context, Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Community } from '../../core/api/types';
import { once } from '../../core/cache';
import { Schedule } from '../../core/jobs/schedule';
import { registerCommands } from '../../core/telegram/commands';
import { esc, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { deleteQuietly, IncomingMessage, messageOf, replyHtml, toUser } from '../../core/telegram/message';
import { configCommands, registerConfigMenu, saveEditedMessage } from './config.menu';
import { answerExtra, extraCommands } from './extras';
import { filterMessage, handlePartnerPost, scheduleMediaRemoval } from './filters';
import { groupCommands } from './groups.commands';
import { moderationCommands, registerModerationButtons } from './moderation.commands';
import { nightModeCommands } from './nightmode';
import { partnerCommands } from './partners';
import { isMember } from './permissions';
import { onRulesChannelJoin, registerRulesButton, rulesCommands } from './rules';
import { guardaoiSchedules } from './schedules';
import { isSupportChat, registerSupportButtons, relayFromStaff, relayFromUser, supportCommands } from './support';
import { handleJoin, handleLeave, registerWelcomeButtons } from './welcome';

/** Conta usada pelo Telegram para repassar posts do canal vinculado. */
const TELEGRAM_SERVICE_ID = 777000;

export function setupGuardaoi(bot: Telegraf, runtime: BotRuntime): Schedule[] {
  registerCommands(bot, runtime, {
    ...moderationCommands(runtime), ...nightModeCommands(runtime), ...supportCommands(runtime), ...partnerCommands(runtime),
    ...extraCommands(runtime), ...rulesCommands(runtime), ...groupCommands(runtime), ...configCommands(),
  }, {
    allowedWhileDisabled: ['registergroup', 'myid', 'logoi', 'rgatendimento'],
    onAdminOnly: async (ctx, call) => {
      await replyHtml(ctx, '🚫 <b>ACESSO NEGADO, JOGADOR!</b>\n\nEste comando é exclusivo dos administradores.');
      await sendLog(ctx.telegram, runtime, 'erro',
        `#ALERTA 🚨 <b>Tentativa sem permissão</b>\n\n<b>👤 Usuário:</b> ${mentionUser(toUser(ctx.from!))}\n<b>🆔 ID:</b> <code>${ctx.from!.id}</code>\n<b>⌨️ Comando:</b> /${call.name}\n<b>💬 Local:</b> ${esc(call.context.communityName ?? 'Privado')}`);
    },
  });
  registerModerationButtons(bot, runtime);
  registerRulesButton(bot, runtime);
  registerSupportButtons(bot, runtime);
  registerWelcomeButtons(bot, runtime);
  registerConfigMenu(bot, runtime);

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
    const group = await runtime.community(chat.id);
    if (!group) return;
    if (is) await joinOnce(ctx, runtime, group, after.user);
    else await handleLeave(ctx.telegram, runtime, group, user, after.status === 'kicked');
  });

  bot.on('message', async (ctx) => {
    const message = messageOf(ctx)!;
    if (ctx.chat.type === 'private') return handlePrivate(ctx, runtime, message);
    const group = await runtime.community(ctx.chat.id);
    if (!group) return;
    if (message.new_chat_members) {
      await deleteQuietly(ctx.telegram, group.chatId, message.message_id);
      for (const user of message.new_chat_members) if (!user.is_bot) await joinOnce(ctx, runtime, group, user);
      return;
    }
    if (message.left_chat_member) return deleteQuietly(ctx.telegram, group.chatId, message.message_id);
    await handleGroupMessage(ctx, runtime, group, message);
  });

  return guardaoiSchedules(bot, runtime);
}

/** A entrada chega como mensagem de serviço e como `chat_member`; só a primeira conta. */
async function joinOnce(ctx: Context, runtime: BotRuntime, group: Community, user: { id: number; first_name: string; last_name?: string; username?: string }): Promise<void> {
  if (!await once(`join:${runtime.botId}:${group.chatId}:${user.id}`, 20)) return;
  await handleJoin(ctx.telegram, runtime, group, { id: user.id, firstName: user.first_name, lastName: user.last_name, username: user.username });
}

async function handlePrivate(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<void> {
  if (message.text?.startsWith('/') || await saveEditedMessage(ctx, runtime, message)) return;
  await relayFromUser(ctx, runtime, message);
}

async function handleGroupMessage(ctx: Context, runtime: BotRuntime, group: Community, message: IncomingMessage): Promise<void> {
  // Posts do canal vinculado e administradores anônimos falam em nome de um chat, não de uma pessoa.
  if (!message.from || message.from.id === TELEGRAM_SERVICE_ID || message.from.is_bot || message.sender_chat) return;
  if (await isSupportChat(runtime, group.chatId)) return relayFromStaff(ctx, runtime, message);
  if (await filterMessage(ctx, runtime, group, message)) return;
  await scheduleMediaRemoval(runtime, group, message);
  await handlePartnerPost(ctx, runtime, group, message);
  await answerExtra(ctx, runtime, message);
}
