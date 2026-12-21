import { Telegraf, Telegram, TelegramError } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Community, TelegramUser } from '../../core/api/types';
import { cached, forget, once } from '../../core/cache';
import { demoteIn, restoreClubMember } from '../../core/telegram/clubTitle';
import { CommandHandler, replyWithError } from '../../core/telegram/commands';
import { esc, formatDateTime, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, editHtml, IncomingMessage, keyboard, replyHtml, requirePrivate, sendExtra, sendPrivate, threadOf, toUser, withRetry } from '../../core/telegram/message';
import { isChatAdmin, isMember, memberStatus, release, restrict } from './permissions';

interface RulesChannel { chatId: number; label: string; url: string | null }

/** Canal de regras, definido com `/logoi regras @canal`. */
export async function rulesChannel(telegram: Telegram, runtime: BotRuntime): Promise<RulesChannel | null> {
  const channel = await runtime.channel('rules');
  if (!channel) return null;
  return cached(`fnbr:rules-channel:${channel.chatId}`, 3600, async () => {
    const chat = await telegram.getChat(channel.chatId).catch(() => null);
    const username = chat && 'username' in chat ? chat.username : undefined;
    const invite = chat && 'invite_link' in chat ? chat.invite_link : undefined;
    return {
      chatId: channel.chatId, label: username ? `@${username}` : esc(chat && 'title' in chat ? chat.title : 'Canal de regras'),
      url: username ? `https://t.me/${username}` : invite ?? null,
    };
  });
}

const membershipKey = (channelId: number, userId: number) => `fnbr:rules-member:${channelId}:${userId}`;

/** Nulo quando o Telegram não confirmou: ninguém é silenciado por isso, mas também nenhum aceite é registrado. */
async function hasJoined(telegram: Telegram, channelId: number, userId: number): Promise<boolean | null> {
  return cached(membershipKey(channelId, userId), 300, () => withRetry(() => telegram.getChatMember(channelId, userId)).then(
    (member) => isMember(member.status) && !(member.status === 'restricted' && !member.is_member),
    (error) => {
      if (error instanceof TelegramError && /user not found|member not found|participant_id_invalid/i.test(error.description)) return false;
      throw error;
    })).catch((error) => {
    console.warn('[Regras] O canal de regras não pôde ser consultado:', error instanceof Error ? error.message : error);
    return null;
  });
}

const NOTICE_SECONDS = 300;

/** Verdadeiro quando a pessoa foi silenciada por não estar no canal de regras. */
export async function enforceRules(telegram: Telegram, runtime: BotRuntime, group: Community, user: TelegramUser, message: IncomingMessage): Promise<boolean> {
  if (!group.config.rulesCheck.status || group.config.rulesCheck.action !== 'mute') return false;
  const channel = await rulesChannel(telegram, runtime);
  if (!channel || await hasJoined(telegram, channel.chatId, user.id) !== false) return false;
  await forget(membershipKey(channel.chatId, user.id));
  await demoteIn(telegram, group.chatId, user.id);
  await restrict(telegram, group.chatId, user.id, group.config.permissions.restricted);
  await runtime.punish({ type: 'mute', user, chatId: group.chatId, source: 'rules', reason: 'Não está no canal de regras' });
  if (await once(`rules-notice:${group.chatId}:${user.id}`, NOTICE_SECONDS)) {
    const notice = await telegram.sendMessage(group.chatId,
      `🚫 <b>Opa, ${mentionUser(user)}!</b>\n\nPara poder enviar mensagens neste grupo, você precisa estar no canal de regras da comunidade!\n\n📜 <b>Entre no canal:</b> ${channel.label}\n\n`
      + '✅ Assim que entrar no canal, suas permissões serão liberadas automaticamente.\n\n<i>É obrigatório permanecer no canal de regras para falar no grupo</i>',
      sendExtra({ replyTo: message.message_id, threadId: threadOf(message), markup: channel.url ? keyboard([[{ text: '📜 Canal de regras', url: channel.url }]]) : undefined }));
    await runtime.scheduleDeletion(group.chatId, notice.message_id, NOTICE_SECONDS, 'notice', user.id);
  }
  return true;
}

/** `uncertain`: grupos que o Telegram não confirmou. O aceite não é registrado neles. */
interface Released { groups: string[]; blocked: string[]; uncertain: string[] }

/** Registra o aceite e libera a pessoa em todos os grupos, menos onde um administrador a silenciou. */
async function acceptRules(telegram: Telegram, runtime: BotRuntime, user: TelegramUser): Promise<Released> {
  const result: Released = { groups: [], blocked: [], uncertain: [] };
  for (const group of await runtime.groups()) {
    const status = await memberStatus(telegram, group.chatId, user.id);
    if (status === 'unknown') result.uncertain.push(group.name);
    if (!isMember(status)) continue;
    const member = await runtime.updateMember(user.id, { chatId: group.chatId, rulesAccepted: true });
    if (member.isMutedManually) {
      result.blocked.push(group.name);
      continue;
    }
    await runtime.revoke('mute', user.id, undefined, group.chatId);
    // Administradores não podem ser restringidos, e nem precisam ser liberados.
    if (isChatAdmin(status)) continue;
    await release(telegram, group.chatId, user.id).then(() => result.groups.push(group.name), () => result.uncertain.push(group.name));
  }
  if (result.groups.length) await restoreClubMember(user.id);
  return result;
}

function logRelease(telegram: Telegram, runtime: BotRuntime, user: TelegramUser, method: string, { groups, blocked }: Released): Promise<unknown> {
  return sendLog(telegram, runtime, 'liberacao',
    `#LIBERACAO 🔓 <b>Permissões Liberadas</b>\n\n<b>👤 Usuário:</b> ${mentionUser(user)}\n<b>🆔 ID:</b> <code>${user.id}</code>\n<b>📅 Data:</b> ${formatDateTime(new Date())}\n`
    + `<b>🎯 Método:</b> ${method}\n\n<b>📋 Grupos:</b>\n${[...groups.map((name) => `✅ ${esc(name)}`), ...blocked.map((name) => `🚫 ${esc(name)}`)].join('\n')}`);
}

const blockedText = (blocked: string[]): string => blocked.length
  ? `⚠️ <b>Atenção:</b> um administrador restringiu você em:\n${blocked.map((name) => `  • ${esc(name)}`).join('\n')}\nFale com os administradores para saber mais.\n\n` : '';

const uncertainText = (names: string[]): string => names.length
  ? `⏳ O Telegram não respondeu sobre: ${names.map(esc).join(', ')}. Use /livre de novo em instantes.\n\n` : '';

/** Entrou no canal de regras: libera sem precisar do /livre. */
export async function onRulesChannelJoin(telegram: Telegram, runtime: BotRuntime, channelId: number, user: TelegramUser): Promise<void> {
  await forget(membershipKey(channelId, user.id));
  const released = await acceptRules(telegram, runtime, user);
  if (!released.groups.length && !released.blocked.length) return;
  await logRelease(telegram, runtime, user, 'Entrada automática no canal de regras', released);
  await sendPrivate(telegram, user.id,
    `🎉 <b>Bem-vindo(a) à comunidade!</b>\n\n${released.groups.length ? '🔓 Suas permissões foram liberadas. Bora mandar bem nos grupos!\n\n' : ''}${blockedText(released.blocked)}⚠️ <b>Lembre-se:</b> é preciso continuar no canal de regras.`);
}

export function rulesCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    livre: async (ctx) => {
      if (!await requirePrivate(ctx)) return;
      const channel = await rulesChannel(ctx.telegram, runtime);
      if (!channel) return replyHtml(ctx, '⚠️ O canal de regras ainda não foi configurado. Fale com os administradores.');
      await replyHtml(ctx,
        `🎮 <b>E aí, soldado!</b>\n\nAntes de droppar na ilha e começar a mandar bala nos grupos, você precisa conhecer as regras do jogo!\n\n📜 Leia as regras da nossa comunidade no canal oficial:\n👉 ${channel.label}\n\n`
        + '⚠️ <b>Importante:</b>\n• Você só vai liberar as mídias (fotos, vídeos, GIFs) se entrar no canal de regras!\n• Sem conhecer as regras = sem mídias no chat 📵\n\n🎯 Pronto pra entrar no esquadrão?\nBora nessa Victory Royale! 👑',
        keyboard([...(channel.url ? [[{ text: '🚌 Entrar no canal de regras', url: channel.url }]] : []), [button('✅ Eu li e concordo', `accept_rules_${ctx.from!.id}`)]]));
    },
  };
}

export function registerRulesButton(bot: Telegraf, runtime: BotRuntime): void {
  bot.action(/^accept_rules_(\d+)$/, async (ctx) => {
    const user = toUser(ctx.from);
    if (Number(ctx.match[1]) !== user.id) return ctx.answerCbQuery('⚠️ Este botão não é para você!', { show_alert: true });
    try {
      const context = await runtime.context(user);
      if (context.userStatus !== 'active') {
        return await ctx.answerCbQuery('⚠️ Sua conta não está ativa na comunidade.', { show_alert: true });
      }
      const channel = await rulesChannel(ctx.telegram, runtime);
      if (!channel) return await ctx.answerCbQuery('⚠️ O canal de regras não está configurado.', { show_alert: true });
      await forget(membershipKey(channel.chatId, user.id));
      const joined = await hasJoined(ctx.telegram, channel.chatId, user.id);
      if (joined === null) {
        return await ctx.answerCbQuery('⏳ O Telegram não confirmou se você está no canal de regras. Nada foi alterado: tente de novo em instantes.', { show_alert: true });
      }
      if (!joined) {
        await forget(membershipKey(channel.chatId, user.id));
        return await ctx.answerCbQuery('⚠️ Você precisa entrar no canal de regras para liberar as mídias! 📜', { show_alert: true });
      }
      await ctx.answerCbQuery('⏳ Liberando...');
      const released = await acceptRules(ctx.telegram, runtime, user);
      const freed = released.groups.length
        ? `🔓 Suas permissões foram liberadas em:\n${released.groups.map((name) => `  • ${esc(name)}`).join('\n')}\n\n📸 Agora você pode enviar fotos, vídeos e GIFs!\n\n`
        : released.blocked.length || released.uncertain.length ? '' : '✅ Regras aceitas! Depois de entrar nos grupos da comunidade, use /livre de novo para liberar as mídias.\n\n';
      await editHtml(ctx, `🎉 <b>Victory Royale!</b>\n\n${freed}${uncertainText(released.uncertain)}${blockedText(released.blocked)}⚠️ <b>Lembre-se:</b>\n• Sempre respeite as regras da comunidade\n• Qualquer dúvida, chame os admins!\n\n🎮 Bora mandar bem nos grupos! GG! 👑`);
      if (released.groups.length) await logRelease(ctx.telegram, runtime, user, 'Comando /livre (botão)', released);
    } catch (error) {
      await replyWithError(ctx, error);
    }
  });
}
