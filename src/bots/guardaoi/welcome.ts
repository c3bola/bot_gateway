import { Telegraf, Telegram } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { restoreClubMember } from '../../core/telegram/clubTitle';
import { mediaSource } from '../../core/telegram/customCommands';
import { ActionRecord, Community, TelegramUser } from '../../core/api/types';
import { registerAction } from '../../core/telegram/commands';
import { esc, formatDateTime, fullName, mentionUser, staffName } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, deleteQuietly, editHtml, keyboard, toUser } from '../../core/telegram/message';
import { renderTemplate, sendTemplate } from '../../core/telegram/templates';
import { checkProfile, detectScript, punishScript } from './filters';
import { DIRECT_BAN, enforce, punish, rememberWelcome } from './moderation.actions';
import { isChatAdmin, memberStatus, release, restrict } from './permissions';

export async function handleJoin(telegram: Telegram, runtime: BotRuntime, group: Community, user: TelegramUser): Promise<void> {
  if (isChatAdmin(await memberStatus(telegram, group.chatId, user.id))) return;

  const { actions } = await runtime.moderationStatus(user.id);
  // O banimento votado pelo Clubinho vale só no grupo onde aconteceu.
  const ban = actions.find((action) => action.type === 'ban' && (action.source !== 'vip-vote' || action.groupId === group.id));
  if (ban) return repeatBan(telegram, runtime, group, user, ban);

  const script = detectScript(fullName(user), group.config.autoDetection);
  if (script) {
    await punishScript(telegram, runtime, group, user, `Auto-detecção: caracteres ${script} no nome`);
    if (group.config.autoDetection.globalAction === 'ban') return;
  }
  // Já punida pelo alfabeto do nome, a pessoa não recebe outra punição pelo perfil.
  const profile = script ? null : await checkProfile(telegram, runtime, group, user);
  if (profile === 'ban') return;
  const isFlagged = script !== null || profile !== null;

  const member = await runtime.updateMember(user.id, {
    chatId: group.chatId, status: 'active', firstName: user.firstName, lastName: user.lastName, username: user.username });
  const mute = actions.find((action) => action.type === 'mute' && action.source !== 'rules' && (action.groupId ? action.groupId === group.id : !group.isVip));
  const isFree = member.rulesAccepted && !mute && !isFlagged;
  if (mute) await enforce(telegram, mute, user.id, [group.chatId]);
  // Sair e voltar não desfaz o silêncio de uma votação aberta: a restrição continua no Telegram.
  else if (member.isMutedManually) return;
  else if (isFree) await release(telegram, group.chatId, user.id).catch(() => undefined);
  else if (!isFlagged) await restrict(telegram, group.chatId, user.id, group.config.permissions.newMembers).catch(() => undefined);

  // Assinante que volta ao grupo recupera o cargo.
  if (!mute && !isFlagged) await restoreClubMember(user.id).catch((error) => console.warn('[Clubinho] Cargo não conferido na entrada:', error instanceof Error ? error.message : error));

  await sendWelcome(telegram, runtime, group, user);
  const warns = actions.filter((action) => action.type === 'warn' && action.groupId === group.id).length;
  await sendLog(telegram, runtime, 'boas-vindas', [
    '#WELCOME 👋', `<b>• Nome:</b> ${mentionUser(user)}`, `<b>• ID:</b> ${runtime.userTag(user.id, group.chatId)}`, `<b>• Username:</b> ${user.username ? `@${user.username}` : 'não possui'}`,
    `<b>• Grupo:</b> ${esc(group.name)}`, `<b>• Data:</b> ${formatDateTime(new Date())}`, '',
    mute ? '🔇 <b>Mute:</b> reaplicado' : isFree ? '✅ <b>Status:</b> livre (regras aceitas)' : '🔒 <b>Status:</b> restrito (aguardando /livre)',
    ...(warns ? [`⚠️ <b>Warns:</b> ${warns}/${group.config.punishments.warnLimit}`] : []),
  ].join('\n'), keyboard([[button('🚫 Banir usuário', `ban_welcome_${user.id}_${group.chatId}`)]]), { chatId: group.chatId, targetId: user.id });
}

/** Quem foi banido em um grupo da comunidade não entra nos outros. */
async function repeatBan(telegram: Telegram, runtime: BotRuntime, group: Community, user: TelegramUser, ban: ActionRecord): Promise<void> {
  const appliesHere = !ban.groupId || ban.groupId === group.id;
  if (appliesHere) {
    await enforce(telegram, ban, user.id, [group.chatId]);
    return;
  }
  // Sem prazo no registro novo: a duração original é aproximada em horas para os dois vencerem juntos.
  const durationHours = ban.expiresAt ? Math.max(1, Math.ceil((Date.parse(ban.expiresAt) - Date.now()) / 3_600_000)) : undefined;
  await punish(telegram, runtime, {
    type: 'ban', user, chatId: group.chatId, source: 'auto-ban-elsewhere', durationHours, reason: `Banido em ${ban.groupName ?? 'outro grupo'}: ${ban.reason ?? 'sem motivo'}`.slice(0, 500),
  }, { userId: user.id, name: fullName(user), username: user.username, by: 'Sistema (ban em outro grupo)' });
}

async function sendWelcome(telegram: Telegram, runtime: BotRuntime, group: Community, user: TelegramUser): Promise<void> {
  const { welcome, messages, nightMode, buttons } = group.config;
  const template = (group.state.nightActive && messages.welcomeNight) || messages.welcome;
  if (!welcome.status || !template.trim()) return;
  const { html, buttons: inline } = renderTemplate(template, { username: mentionUser(user), start: nightMode.start, end: nightMode.end, group: esc(group.name) });
  if (welcome.deletePrevious) await deleteQuietly(telegram, group.chatId, group.state.welcomeMessageId);
  const content = { html, buttons: [...inline, ...buttons.map(({ text, url }) => [{ text, url }])] };
  const withMedia = async () => sendTemplate(telegram, group.chatId, { ...content, media: { type: welcome.mediaType, fileId: await mediaSource(welcome.media) } });
  // Uma mídia que sumiu não pode calar as boas-vindas.
  const sent = await (welcome.media ? withMedia().catch((error) => {
    console.warn(`[GuardaOi] Mídia das boas-vindas recusada em ${group.name}:`, error instanceof Error ? error.message : error);
    return sendTemplate(telegram, group.chatId, content);
  }) : sendTemplate(telegram, group.chatId, content)).catch((error) => {
    console.error(`[GuardaOi] Boas-vindas não enviadas em ${group.name}:`, error instanceof Error ? error.message : error);
    return null;
  });
  if (!sent) return;
  await rememberWelcome(group.chatId, user, sent.message_id);
  await runtime.updateCommunity(group.chatId, { state: { welcomeMessageId: sent.message_id } });
}

export async function handleLeave(telegram: Telegram, runtime: BotRuntime, group: Community, user: TelegramUser, kicked: boolean): Promise<void> {
  await runtime.updateMember(user.id, {
    chatId: group.chatId, status: kicked ? 'kicked' : 'left', firstName: user.firstName, lastName: user.lastName, username: user.username });
  if (kicked || !group.config.messages.leave.trim()) return;
  const { html, buttons } = renderTemplate(group.config.messages.leave, { username: mentionUser(user), group: esc(group.name) });
  await sendTemplate(telegram, group.chatId, { html, buttons }).catch(() => undefined);
}

export function registerWelcomeButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^ban_welcome_(\d+)_(-?\d+)$/, { command: 'ban', chatId: (match) => Number(match[2]) }, async (ctx, [, user, chat]) => {
    if ((await runtime.authorize(ctx.from!.id, Number(chat), 'ban')).role !== 'owner') return ctx.answerCbQuery(DIRECT_BAN.slice(0, 200), { show_alert: true });
    const userId = Number(user);
    const chatId = Number(chat);
    const status = await memberStatus(ctx.telegram, chatId, userId);
    if (status === 'unknown') return ctx.answerCbQuery('⏳ O Telegram não respondeu. Tente novamente em instantes.', { show_alert: true });
    if (isChatAdmin(status)) return ctx.answerCbQuery('❌ Não é possível punir administradores do grupo.', { show_alert: true });
    const person = await ctx.telegram.getChatMember(chatId, userId).then((member) => toUser(member.user), () => ({ id: userId } as TelegramUser));
    const result = await punish(ctx.telegram, runtime, { type: 'ban', user: person, chatId, moderatorId: ctx.from!.id, source: 'manual', reason: 'Banido pelas boas-vindas' },
      { userId, name: fullName(person), username: person.username, by: fullName(toUser(ctx.from!)) });
    if (result.failed) return ctx.answerCbQuery('❌ O Telegram recusou o banimento. Verifique minhas permissões.', { show_alert: true });
    const message = ctx.callbackQuery!.message;
    await editHtml(ctx, `${esc(message && 'text' in message ? message.text : '')}\n\n🚫 <b>BANIDO</b> por ${staffName(toUser(ctx.from!))} em ${formatDateTime(new Date())}`,
      keyboard([[button('🔓 Desbanir usuário', `unban_${userId}_${chatId}`)]]));
  });
}
