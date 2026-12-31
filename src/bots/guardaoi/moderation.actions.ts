import { Context, Telegram } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import { BotRuntime } from '../../core/api/runtime';
import { ActionOutcome, ActionRecord, ActionType, CommandResponse, Community, NewAction, TelegramUser } from '../../core/api/types';
import { redisClient } from '../../core/redis';
import { notifyUnbanned } from '../../core/telegram/clubNotice';
import { demoteIn, fetchMember, restoreClubMember } from '../../core/telegram/clubTitle';
import { sendResponse } from '../../core/telegram/customCommands';
import { esc, formatDateTime, fullName, mention, messageLink, plainName, userTag } from '../../core/telegram/html';
import { SentLog, sendLog } from '../../core/telegram/logs';
import { button, deleteQuietly, IncomingMessage, keyboard, sendExtra, sendPrivate, toUser, withRetry } from '../../core/telegram/message';
import { release, restrict, SILENCED } from './permissions';

/** Corpo de `/internal/bots/:botId/moderate`, pedido pelo painel. */
export interface ModerationOrder {
  operation: 'apply' | 'revoke' | 'edit_reason';
  telegramUserId?: number;
  chatIds?: number[];
  /** Grupo do pedido: a punição de um assinante alcança outros. */
  originChatId?: number;
  clubSuspended?: boolean;
  /** Quem retirou a punição. */
  by?: string | null;
  /** Ao desfazer um banimento sem registro, só o tipo e o grupo. */
  action: ActionRecord;
  warnCount?: number;
  warnLimit?: number;
  escalation?: ActionRecord | null;
  user?: { telegramId: number | null; name: string; username: string | null } | null;
  logChatId?: number;
  logMessageId?: number;
}

const WEEK = 7 * 86_400;
const welcomeKey = (chatId: number, userId: number) => `fnbr:welcome:${chatId}:${userId}`;

const newcomerKey = (chatId: number, messageId: number) => `fnbr:welcome-of:${chatId}:${messageId}`;

export async function rememberWelcome(chatId: number, user: TelegramUser, messageId: number): Promise<void> {
  await redisClient.set(welcomeKey(chatId, user.id), String(messageId), { EX: WEEK }).catch(() => undefined);
  await redisClient.set(newcomerKey(chatId, messageId), JSON.stringify(user), { EX: WEEK }).catch(() => undefined);
}

/** De quem fala a mensagem de boas-vindas. Sem registro (anterior a esta versão), vale a menção da última que o bot publicou. */
async function newcomerOf(group: Community, message: IncomingMessage): Promise<TelegramUser | null> {
  const saved = await redisClient.get(newcomerKey(group.chatId, message.message_id)).catch(() => null);
  if (saved) return JSON.parse(saved) as TelegramUser;
  if (message.message_id !== group.state.welcomeMessageId) return null;
  const mentioned = (message.entities ?? message.caption_entities ?? []).flatMap((entity) => entity.type === 'text_mention' ? [entity.user] : []);
  return new Set(mentioned.map((user) => user.id)).size === 1 ? toUser(mentioned[0]) : null;
}

export interface Suspect { user: TelegramUser; messageId: number; text: string | null }

/**
 * Pessoa de quem trata a mensagem respondida. A de boas-vindas é do bot, mas fala de quem acabou de entrar: responder a ela é responder
 * a essa pessoa. Nulo para outros bots, canais e administradores anônimos.
 */
export async function suspectOf({ botInfo }: Pick<Context, 'botInfo'>, group: Community, replied: IncomingMessage | undefined): Promise<Suspect | null> {
  if (!replied?.from) return null;
  if (replied.from.id === botInfo.id) {
    const user = await newcomerOf(group, replied);
    return user && { user, messageId: replied.message_id, text: '(entrou no grupo: mensagem de boas-vindas)' };
  }
  if (replied.from.is_bot || replied.sender_chat) return null;
  return { user: toUser(replied.from), messageId: replied.message_id, text: (replied.text ?? replied.caption)?.slice(0, 500) ?? null };
}

/** A mensagem de boas-vindas de quem foi banido também sai do grupo. */
async function deleteWelcome(telegram: Telegram, chatId: number, userId: number): Promise<void> {
  const messageId = await redisClient.get(welcomeKey(chatId, userId)).catch(() => null);
  if (messageId) await deleteQuietly(telegram, chatId, Number(messageId));
}

const TITLES: Record<ActionType, string> = { ban: '#BAN 🚫', mute: '#MUTE 🔇', warn: '#WARN ⚠️' };

/** Executa no Telegram e devolve os grupos que recusaram. */
async function inChats(chatIds: number[], operation: (chatId: number) => Promise<unknown>): Promise<number[]> {
  const failed: number[] = [];
  for (const chatId of chatIds) await operation(chatId).catch(() => failed.push(chatId));
  return failed;
}

/** O título do Clubinho é um cargo, e o Telegram não pune quem tem cargo: ele sai antes. */
export function enforce(telegram: Telegram, action: Pick<ActionRecord, 'type' | 'expiresAt'>, userId: number, chatIds: number[]): Promise<number[]> {
  if (action.type === 'ban') {
    const until = action.expiresAt ? Math.floor(Date.parse(action.expiresAt) / 1000) : undefined;
    return inChats(chatIds, async (chatId) => {
      await demoteIn(telegram, chatId, userId);
      await withRetry(() => telegram.banChatMember(chatId, userId, until));
    });
  }
  if (action.type === 'mute') {
    return inChats(chatIds, async (chatId) => {
      await demoteIn(telegram, chatId, userId);
      await restrict(telegram, chatId, userId, SILENCED, action.expiresAt);
    });
  }
  return Promise.resolve([]);
}

export function lift(telegram: Telegram, type: ActionType, userId: number, chatIds: number[]): Promise<number[]> {
  if (type === 'ban') return inChats(chatIds, (chatId) => withRetry(() => telegram.unbanChatMember(chatId, userId, { only_if_banned: true })));
  if (type === 'mute') return inChats(chatIds, (chatId) => release(telegram, chatId, userId));
  return Promise.resolve([]);
}

export interface LogDetails { userId: number; name: string; username?: string | null; by: string; /** Modo do grupo, para a hashtag do ID. */ mode?: string | null; originalText?: string; note?: string; actorId?: number; failed?: boolean }

const REFUSED = 'O Telegram recusou: o bot não é administrador ou não tem o direito necessário.';

export function actionLogText(action: ActionRecord, details: LogDetails, logId?: number): string {
  const lines = [
    details.failed ? `${TITLES[action.type]} ❌ <b>NÃO APLICADO</b>` : TITLES[action.type], '',
    ...(details.failed ? [`<b>• Falha:</b> ${REFUSED}`] : []),
    `<b>• Nome:</b> ${mention(details.userId, details.name)}`,
    `<b>• ID:</b> ${userTag(details.userId, details.mode)}`,
    `<b>• Username:</b> ${details.username ? `@${esc(details.username)}` : 'não possui'}`,
    `<b>• Grupo:</b> ${esc(action.groupName ?? 'Todos')}`,
    `<b>• Data:</b> ${formatDateTime(action.createdAt)}`,
    ...(action.type === 'warn' ? [] : [`<b>• Duração:</b> ${action.expiresAt ? `até ${formatDateTime(action.expiresAt)}` : 'indefinida'}`]),
    `<b>• Por:</b> ${plainName(details.by)}`,
    `<b>• Motivo:</b> ${esc(action.reason ?? 'Não informado')}`,
  ];
  if (details.note) lines.push(details.note);
  if (details.originalText) lines.push('', '<b>📜 Mensagem original do usuário:</b>', `<pre>${esc(details.originalText.slice(0, 1500))}</pre>`);
  if (logId) lines.push('', `<b>📝 Log ID:</b> <code>${logId}</code>`, '<i>Edite o motivo pelo Painel Administrativo em Membros.</i>');
  return lines.join('\n');
}

export const undoBanKeyboard = (userId: number, chatId: number): InlineKeyboardMarkup => keyboard([[button('🔓 Desbanir', `unban_${userId}_${chatId}`)]]);

/** Publica a punição no tópico dela. No banimento, o ID do log entra no próprio texto. */
export async function logAction(telegram: Telegram, runtime: BotRuntime, action: ActionRecord, about: LogDetails, chatId: number, kind: string = action.type): Promise<SentLog | null> {
  const details: LogDetails = { ...about, mode: (await runtime.community(chatId).catch(() => undefined))?.mode };
  // Não há o que desfazer quando o banimento não aconteceu.
  const markup = action.type === 'ban' && !details.failed ? undoBanKeyboard(details.userId, chatId) : undefined;
  return sendLog(telegram, runtime, kind, actionLogText(action, details), markup, {
    outcome: details.failed ? 'failed' : 'applied', chatId, actorId: details.actorId, targetId: details.userId, reference: action.id,
    finalText: action.type === 'ban' ? (messageId) => actionLogText(action, details, messageId) : undefined,
  });
}

/** Grava a punição, executa no Telegram e publica o log. */
export async function punish(
  telegram: Telegram, runtime: BotRuntime, request: NewAction & { chatId: number }, details: LogDetails, logKind?: string,
): Promise<ActionOutcome & { log: SentLog | null; failed: boolean }> {
  return carryOut(telegram, runtime, await runtime.punish(request), request, details, logKind);
}

const SUSPENDED_NOTE = '<b>• Clubinho:</b> benefícios suspensos enquanto a punição valer';

/** Executa no Telegram uma punição já gravada pela API, em todos os grupos onde ela vale, e publica o log. */
export async function carryOut(
  telegram: Telegram, runtime: BotRuntime, outcome: ActionOutcome, request: { chatId: number; moderatorId?: number }, details: LogDetails, logKind?: string,
): Promise<ActionOutcome & { log: SentLog | null; failed: boolean }> {
  const { chatIds, clubSuspended } = outcome;
  let refusedElsewhere = 0;
  // O Telegram decide: uma punição recusada no grupo do pedido não continua valendo só no banco.
  const apply = async (action: ActionRecord): Promise<boolean> => {
    if (action.type === 'warn') return false;
    const failedChats = await enforce(telegram, action, details.userId, chatIds);
    const refused = chatIds.includes(request.chatId) ? failedChats.includes(request.chatId) : chatIds.length > 0 && failedChats.length === chatIds.length;
    refusedElsewhere = refused ? 0 : failedChats.length;
    if (refused) {
      await runtime.updateAction(action.id, { executionError: REFUSED });
      // Nada continua valendo pela metade nos outros grupos.
      await lift(telegram, action.type, details.userId, chatIds.filter((chatId) => !failedChats.includes(chatId)));
      if (clubSuspended) await restoreClubMember(details.userId);
    }
    return refused;
  };
  const actionFailed = await apply(outcome.action);
  const escalationFailed = outcome.escalation ? await apply(outcome.escalation) : false;
  const failed = actionFailed || escalationFailed;
  const punished = outcome.escalation ?? outcome.action;
  const notes = [details.note, clubSuspended && !failed && SUSPENDED_NOTE, refusedElsewhere && `<b>• Atenção:</b> ${refusedElsewhere} grupo(s) recusaram a punição`].filter(Boolean).join('\n') || undefined;
  if (clubSuspended && !failed) await notifySuspended(telegram, details.userId, punished);
  if (!failed && punished.type === 'ban') for (const chatId of chatIds) await deleteWelcome(telegram, chatId, details.userId);
  const log = await logAction(telegram, runtime, outcome.action, { ...details, note: outcome.escalation ? details.note : notes, actorId: request.moderatorId, failed: actionFailed }, request.chatId, logKind);
  if (log) await runtime.updateAction(outcome.action.id, { logChatId: log.chatId, logMessageId: log.messageId });
  if (outcome.escalation) {
    const escalationLog = await logAction(telegram, runtime, outcome.escalation, { ...details, note: notes, by: 'Sistema', originalText: undefined, failed: escalationFailed }, request.chatId);
    if (escalationLog) await runtime.updateAction(outcome.escalation.id, { logChatId: escalationLog.chatId, logMessageId: escalationLog.messageId });
  }
  return { ...outcome, log, failed };
}

/** O assinante precisa saber que perdeu os benefícios e onde tratar do assunto. Quem nunca falou com o bot só não recebe o aviso. */
const notifySuspended = (telegram: Telegram, userId: number, { type, source, reason, expiresAt }: ActionRecord): Promise<boolean> => sendPrivate(telegram, userId,
  source === 'club-conflict'
    ? '⚖️ <b>Denúncia entre membros do Clubinho</b>\n\nVocê e a outra pessoa estão em silêncio nos grupos e com os benefícios do Clubinho suspensos até a equipe resolver o caso.\n\n🎫 Use /atendimento aqui para contar o que aconteceu.'
    : `${type === 'ban' ? '🚫 <b>Você foi banido dos grupos da comunidade</b>' : '🔇 <b>Você foi silenciado nos grupos da comunidade</b>'}\n\n📋 <b>Motivo:</b> ${esc(reason ?? 'não informado')}\n`
      + `📅 <b>Duração:</b> ${expiresAt ? `até ${formatDateTime(expiresAt)}` : 'indefinida'}\n⭐ Os seus benefícios do Clubinho ficam suspensos enquanto isso.\n\n🎫 Para pedir revisão, use /atendimento aqui.`);

/** Banida em algum dos grupos, também por alguém que usou o próprio Telegram. */
async function isBannedIn(telegram: Telegram, userId: number, chatIds: number[]): Promise<boolean> {
  for (const chatId of chatIds) if ((await fetchMember(telegram, chatId, userId).catch(() => null))?.status === 'kicked') return true;
  return false;
}

/** Solta a pessoa no Telegram e só então encerra a punição no banco. Sem grupo, vale para todos. */
export async function releasePerson(
  telegram: Telegram, runtime: BotRuntime, type: 'ban' | 'mute', userId: number, moderatorId: number, chatId?: number,
): Promise<{ released: boolean; failed: number[]; isNotified: boolean }> {
  const { actions, globalChatIds } = await runtime.moderationStatus(userId);
  const isGlobal = !chatId || actions.some((action) => action.type === type && !action.groupId);
  const chatIds = [...new Set([...(chatId ? [chatId] : (await runtime.groups()).map((group) => group.chatId)), ...(isGlobal ? globalChatIds[type] : [])])];
  const wasBanned = type === 'ban' && (actions.some((action) => action.type === 'ban') || await isBannedIn(telegram, userId, chatIds));
  const failed = await lift(telegram, type, userId, chatIds);
  if (chatId ? failed.includes(chatId) : failed.length === chatIds.length) {
    // O grupo do pedido recusou: a punição continua valendo onde já tinha sido retirada.
    const current = actions.find((action) => action.type === type && !action.groupId);
    if (current) await enforce(telegram, current, userId, chatIds.filter((id) => !failed.includes(id)));
    return { released: false, failed, isNotified: false };
  }
  await runtime.revoke(type, userId, moderatorId, chatId);
  await restoreClubMember(userId);
  const groupName = isGlobal ? null : (await runtime.community(chatId!))?.name ?? null;
  return { released: true, failed, isNotified: wasBanned && await notifyUnbanned(userId, groupName).catch(() => false) };
}

export const DIRECT_BAN = '🚫 Só um Super Admin pode banir diretamente.\n\nUse /mute ou /warn, ou peça a um membro do Clubinho que responda à mensagem com /ban para abrir uma votação.';
export const DEFAULT_REASON = 'Violação das regras do grupo';

/** Aviso do grupo sobre um banimento, com o texto escolhido no painel. */
export function banNotice(group: Community, user: TelegramUser, { action, log }: { action: ActionRecord; log: SentLog | null }): string {
  const link = log ? `\nConfira detalhes da bananada <a href="${messageLink(log.chatId, log.messageId)}">aqui</a>` : '';
  return fillTemplate(group.config.messages.ban || '🚫 {{username}} foi banido.', { username: mention(user.id, fullName(user)), reason: esc(action.reason) }) + link;
}

export const detailsLink = (log: SentLog | null): string => log ? `\n<a href="${messageLink(log.chatId, log.messageId)}">Ver detalhes</a>` : '';

export const fillTemplate = (template: string, values: Record<string, string | number>): string =>
  template.replace(/{{(\w+)}}/g, (tag, name: string) => name in values ? String(values[name]) : tag);

/**
 * Punição pedida no painel. A API já gravou e espera o resultado: se nenhum grupo aceitar, o erro faz a gravação ser desfeita.
 * Por isso nada aqui chama a API sobre esta punição.
 */
export async function applyModeration(telegram: Telegram, runtime: BotRuntime, order: ModerationOrder): Promise<{ failedChatIds: number[]; log: SentLog | null; html?: string; wasBanned?: boolean }> {
  if (order.operation === 'edit_reason') {
    if (order.logChatId && order.logMessageId && order.user?.telegramId) {
      const text = actionLogText(order.action, {
        userId: order.user.telegramId,
        name: order.user.name,
        username: order.user.username,
        by: order.action.moderator ?? 'Administrador',
        note: '✏️ Motivo atualizado pelo painel.',
        mode: order.chatIds?.[0] ? (await runtime.community(order.chatIds[0]).catch(() => undefined))?.mode : null,
      }, order.logMessageId);
      const markup = order.action.type === 'ban' && order.action.status === 'active' ? undoBanKeyboard(order.user.telegramId, order.chatIds?.[0] ?? 0) : undefined;
      const isEdited = await telegram.editMessageText(order.logChatId, order.logMessageId, undefined, text, sendExtra({ markup })).then(() => true, () => false);
      return { failedChatIds: [], log: { chatId: order.logChatId, messageId: order.logMessageId }, html: isEdited ? text : undefined };
    }
    return { failedChatIds: [], log: order.logChatId && order.logMessageId ? { chatId: order.logChatId, messageId: order.logMessageId } : null };
  }
  const { action } = order;
  const userId = order.telegramUserId!;
  const chatIds = order.chatIds ?? [];
  const target = order.escalation ?? action;
  const wasBanned = order.operation === 'revoke' && action.type === 'ban' && await isBannedIn(telegram, userId, chatIds);
  const failedChatIds = order.operation === 'apply' ? await enforce(telegram, target, userId, chatIds) : await lift(telegram, action.type, userId, chatIds);
  if (chatIds.length && failedChatIds.length === chatIds.length) {
    throw Object.assign(new Error('O Telegram recusou a operação. Confira se o bot é administrador do grupo e se a pessoa não é.'), { statusCode: 502 });
  }
  if (order.operation === 'apply' && order.clubSuspended) await notifySuspended(telegram, userId, target);
  const person = await telegram.getChat(userId).catch(() => null);
  const name = person && 'first_name' in person ? person.first_name : `ID ${userId}`;
  const username = person && 'username' in person ? person.username : null;
  const details: LogDetails = { userId, name, username, by: `${action.moderator ?? 'Administrador'} (painel)`,
    note: [order.clubSuspended && SUSPENDED_NOTE, failedChatIds.length && `<b>• Atenção:</b> ${failedChatIds.length} grupo(s) recusaram a operação`].filter(Boolean).join('\n') || undefined };

  if (order.operation === 'revoke') {
    // Sem registro e sem banimento no Telegram, nada mudou.
    if (!action.id && !wasBanned) return { failedChatIds, log: null, wasBanned };
    const log = await sendLog(telegram, runtime, 'liberacao',
      `#LIBERACAO 🔓 <b>Punição removida pelo painel</b>\n\n<b>👤 Usuário:</b> ${mention(userId, name)}\n<b>🆔 ID:</b> ${runtime.userTag(userId, chatIds[0])}\n`
      + `<b>📋 Grupo:</b> ${esc(action.groupName ?? 'Todos')}\n<b>Punição:</b> ${action.type}${order.by ? `\n<b>👮 Por:</b> ${plainName(order.by)}` : ''}${failedChatIds.length ? `\n<b>• Atenção:</b> ${failedChatIds.length} grupo(s) recusaram a operação` : ''}`,
      undefined, { outcome: 'reverted', chatId: chatIds.length === 1 ? chatIds[0] : null, targetId: userId, reference: action.id });
    return { failedChatIds, log, wasBanned };
  }
  if (target.type === 'ban') {
    const failedSet = new Set(failedChatIds);
    for (const chatId of chatIds) {
      if (!failedSet.has(chatId)) await deleteWelcome(telegram, chatId, userId);
    }
  }
  const log = await logAction(telegram, runtime, action, details, chatIds[0]);
  const escalationLog = order.escalation
    ? await logAction(telegram, runtime, order.escalation, { ...details, by: 'Sistema' }, chatIds[0])
    : null;
  const warnedChat = action.type === 'warn' ? order.originChatId ?? chatIds[0] : undefined;
  if (warnedChat) {
    const group = await runtime.community(warnedChat);
    const mentionHtml = mention(userId, name);
    const text = order.escalation?.type === 'ban'
      ? fillTemplate(group?.config.messages.ban || '🚫 {{username}} foi banido.', {
        username: mentionHtml, reason: esc(order.escalation.reason ?? action.reason ?? 'Não informado'),
      }) + (escalationLog ? `\nConfira detalhes <a href="${messageLink(escalationLog.chatId, escalationLog.messageId)}">aqui</a>` : '')
      : '';
    if (text) await telegram.sendMessage(warnedChat, text, sendExtra({})).catch(() => undefined);
    else if (group) {
      const response = await warnResponse(runtime, group, {
        username: mentionHtml, warns: order.warnCount ?? 1, limit: order.warnLimit ?? 3, reason: esc(action.reason ?? 'Não informado'),
      }, (order.escalation ? '\n🔇 Esta foi a última advertência: a pessoa foi silenciada.' : '') + detailsLink(log));
      await sendResponse(telegram, warnedChat, response).catch(() => undefined);
    }
  }
  return { failedChatIds, log };
}

/** A punição já foi aplicada: se a API não responder agora, o aviso sai com o texto do grupo. */
export async function warnResponse(
  runtime: BotRuntime, group: Community, values: Record<string, string | number>, suffix: string, common: Record<string, string | number> = {},
): Promise<CommandResponse> {
  try {
    return await runtime.response('warn', { chatId: group.chatId, values: { ...common, ...values }, suffix });
  } catch (error) {
    console.error('[moderação] A resposta do /warn não pôde ser composta:', error instanceof Error ? error.message : error);
    return { text: fillTemplate(group.config.messages.warn, values) + suffix, mediaUrl: null, buttons: [], origin: 'group', issues: [] };
  }
}
