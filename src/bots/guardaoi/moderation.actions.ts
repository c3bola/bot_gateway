import { Telegram } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import { BotRuntime } from '../../core/api/runtime';
import { ActionOutcome, ActionRecord, ActionType, CommandResponse, Community, NewAction } from '../../core/api/types';
import { redisClient } from '../../core/redis';
import { sendResponse } from '../../core/telegram/customCommands';
import { esc, formatDateTime, mention, messageLink } from '../../core/telegram/html';
import { SentLog, sendLog } from '../../core/telegram/logs';
import { button, deleteQuietly, keyboard, sendExtra, withRetry } from '../../core/telegram/message';
import { release, restrict, SILENCED } from './permissions';

/** Corpo de `/internal/bots/:botId/moderate`, pedido pelo painel. */
export interface ModerationOrder {
  operation: 'apply' | 'revoke' | 'edit_reason';
  telegramUserId?: number;
  chatIds?: number[];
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

export async function rememberWelcome(chatId: number, userId: number, messageId: number): Promise<void> {
  await redisClient.set(welcomeKey(chatId, userId), String(messageId), { EX: WEEK }).catch(() => undefined);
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

export function enforce(telegram: Telegram, action: Pick<ActionRecord, 'type' | 'expiresAt'>, userId: number, chatIds: number[]): Promise<number[]> {
  if (action.type === 'ban') {
    const until = action.expiresAt ? Math.floor(Date.parse(action.expiresAt) / 1000) : undefined;
    return inChats(chatIds, (chatId) => withRetry(() => telegram.banChatMember(chatId, userId, until)));
  }
  if (action.type === 'mute') return inChats(chatIds, (chatId) => restrict(telegram, chatId, userId, SILENCED, action.expiresAt));
  return Promise.resolve([]);
}

export function lift(telegram: Telegram, type: ActionType, userId: number, chatIds: number[]): Promise<number[]> {
  if (type === 'ban') return inChats(chatIds, (chatId) => withRetry(() => telegram.unbanChatMember(chatId, userId, { only_if_banned: true })));
  if (type === 'mute') return inChats(chatIds, (chatId) => release(telegram, chatId, userId));
  return Promise.resolve([]);
}

export interface LogDetails { userId: number; name: string; username?: string | null; by: string; originalText?: string; note?: string; actorId?: number; failed?: boolean }

const REFUSED = 'O Telegram recusou: o bot não é administrador ou não tem o direito necessário.';

export function actionLogText(action: ActionRecord, details: LogDetails, logId?: number): string {
  const lines = [
    details.failed ? `${TITLES[action.type]} ❌ <b>NÃO APLICADO</b>` : TITLES[action.type], '',
    ...(details.failed ? [`<b>• Falha:</b> ${REFUSED}`] : []),
    `<b>• Nome:</b> ${mention(details.userId, details.name)}`,
    `<b>• ID:</b> <code>${details.userId}</code>`,
    `<b>• Username:</b> ${details.username ? `@${esc(details.username)}` : 'não possui'}`,
    `<b>• Grupo:</b> ${esc(action.groupName ?? 'Todos')}`,
    `<b>• Data:</b> ${formatDateTime(action.createdAt)}`,
    ...(action.type === 'warn' ? [] : [`<b>• Duração:</b> ${action.expiresAt ? `até ${formatDateTime(action.expiresAt)}` : 'indefinida'}`]),
    `<b>• Por:</b> ${esc(details.by)}`,
    `<b>• Motivo:</b> ${esc(action.reason ?? 'Não informado')}`,
  ];
  if (details.note) lines.push(details.note);
  if (details.originalText) lines.push('', '<b>📜 Mensagem original do usuário:</b>', `<pre>${esc(details.originalText.slice(0, 1500))}</pre>`);
  if (logId) lines.push('', `<b>📝 Log ID:</b> <code>${logId}</code>`, '<i>Edite o motivo pelo Painel Administrativo em Membros.</i>');
  return lines.join('\n');
}

export const undoBanKeyboard = (userId: number, chatId: number): InlineKeyboardMarkup => keyboard([[button('🔓 Desbanir', `unban_${userId}_${chatId}`)]]);

/** Publica a punição no tópico dela. O ID do log entra no próprio texto, porque o /editban depende dele. */
export async function logAction(telegram: Telegram, runtime: BotRuntime, action: ActionRecord, details: LogDetails, chatId: number, kind: string = action.type): Promise<SentLog | null> {
  // Não há o que desfazer quando o banimento não aconteceu.
  const markup = action.type === 'ban' && !details.failed ? undoBanKeyboard(details.userId, chatId) : undefined;
  const log = await sendLog(telegram, runtime, kind, actionLogText(action, details), markup, {
    outcome: details.failed ? 'failed' : 'applied', chatId, actorId: details.actorId, targetId: details.userId, reference: action.id,
  });
  if (log && action.type === 'ban') {
    await telegram.editMessageText(log.chatId, log.messageId, undefined, actionLogText(action, details, log.messageId), { parse_mode: 'HTML', reply_markup: markup }).catch(() => undefined);
  }
  return log;
}

/** Grava a punição, executa no Telegram e publica o log. */
export async function punish(
  telegram: Telegram, runtime: BotRuntime, request: NewAction & { chatId: number }, details: LogDetails, logKind?: string,
): Promise<ActionOutcome & { log: SentLog | null; failed: boolean }> {
  const outcome = await runtime.punish(request);
  // O Telegram decide: uma punição recusada não continua valendo só no banco.
  const apply = async (action: ActionRecord): Promise<boolean> => {
    const refused = (await enforce(telegram, action, details.userId, [request.chatId])).length > 0;
    if (refused) await runtime.updateAction(action.id, { executionError: REFUSED });
    return refused;
  };
  const actionFailed = await apply(outcome.action);
  const escalationFailed = outcome.escalation ? await apply(outcome.escalation) : false;
  const failed = actionFailed || escalationFailed;
  if (!failed && (outcome.escalation ?? outcome.action).type === 'ban') await deleteWelcome(telegram, request.chatId, details.userId);
  const log = await logAction(telegram, runtime, outcome.action, { ...details, actorId: request.moderatorId, failed: actionFailed }, request.chatId, logKind);
  if (log) await runtime.updateAction(outcome.action.id, { logChatId: log.chatId, logMessageId: log.messageId });
  if (outcome.escalation) {
    const escalationLog = await logAction(telegram, runtime, outcome.escalation, { ...details, by: 'Sistema', originalText: undefined, failed: escalationFailed }, request.chatId);
    if (escalationLog) await runtime.updateAction(outcome.escalation.id, { logChatId: escalationLog.chatId, logMessageId: escalationLog.messageId });
  }
  return { ...outcome, log, failed };
}

export const detailsLink = (log: SentLog | null): string => log ? `\n<a href="${messageLink(log.chatId, log.messageId)}">Ver detalhes</a>` : '';

export const fillTemplate = (template: string, values: Record<string, string | number>): string =>
  template.replace(/{{(\w+)}}/g, (tag, name: string) => name in values ? String(values[name]) : tag);

/**
 * Punição pedida no painel. A API já gravou e espera o resultado: se nenhum grupo aceitar, o erro faz a gravação ser desfeita.
 * Por isso nada aqui chama a API sobre esta punição.
 */
export async function applyModeration(telegram: Telegram, runtime: BotRuntime, order: ModerationOrder): Promise<{ failedChatIds: number[]; log: SentLog | null }> {
  if (order.operation === 'edit_reason') {
    if (order.logChatId && order.logMessageId && order.user?.telegramId) {
      const text = actionLogText(order.action, {
        userId: order.user.telegramId,
        name: order.user.name,
        username: order.user.username,
        by: order.action.moderator ?? 'Administrador',
        note: '✏️ Motivo atualizado pelo painel.',
      }, order.logMessageId);
      await telegram.editMessageText(order.logChatId, order.logMessageId, undefined, text, sendExtra({})).catch(() => undefined);
    }
    return { failedChatIds: [], log: order.logChatId && order.logMessageId ? { chatId: order.logChatId, messageId: order.logMessageId } : null };
  }
  const { action } = order;
  const userId = order.telegramUserId!;
  const chatIds = order.chatIds ?? [];
  const target = order.escalation ?? action;
  const failedChatIds = order.operation === 'apply' ? await enforce(telegram, target, userId, chatIds) : await lift(telegram, action.type, userId, chatIds);
  if (chatIds.length && failedChatIds.length === chatIds.length) {
    throw Object.assign(new Error('O Telegram recusou a operação. Confira se o bot é administrador do grupo e se a pessoa não é.'), { statusCode: 502 });
  }
  const person = await telegram.getChat(userId).catch(() => null);
  const name = person && 'first_name' in person ? person.first_name : `ID ${userId}`;
  const username = person && 'username' in person ? person.username : null;
  const details: LogDetails = { userId, name, username, by: `${action.moderator ?? 'Administrador'} (painel)` };

  if (order.operation === 'revoke') {
    const log = await sendLog(telegram, runtime, 'liberacao',
      `#LIBERACAO 🔓 <b>Punição removida pelo painel</b>\n\n<b>👤 Usuário:</b> ${mention(userId, name)}\n<b>🆔 ID:</b> <code>${userId}</code>\n`
      + `<b>📋 Grupo:</b> ${esc(action.groupName ?? 'Todos')}\n<b>Punição:</b> ${action.type}`,
      undefined, { outcome: 'reverted', chatId: chatIds.length === 1 ? chatIds[0] : null, targetId: userId, reference: action.id });
    return { failedChatIds, log };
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
  if (action.type === 'warn' && chatIds.length === 1) {
    const group = await runtime.community(chatIds[0]);
    const mentionHtml = mention(userId, name);
    const text = order.escalation?.type === 'ban'
      ? fillTemplate(group?.config.messages.ban || '🚫 {{username}} foi banido.', {
        username: mentionHtml, reason: esc(order.escalation.reason ?? action.reason ?? 'Não informado'),
      }) + (escalationLog ? `\nConfira detalhes <a href="${messageLink(escalationLog.chatId, escalationLog.messageId)}">aqui</a>` : '')
      : '';
    if (text) await telegram.sendMessage(chatIds[0], text, sendExtra({})).catch(() => undefined);
    else if (group) {
      const response = await warnResponse(runtime, group, {
        username: mentionHtml, warns: order.warnCount ?? 1, limit: order.warnLimit ?? 3, reason: esc(action.reason ?? 'Não informado'),
      }, (order.escalation ? '\n🔇 Esta foi a última advertência: a pessoa foi silenciada.' : '') + detailsLink(log));
      await sendResponse(telegram, chatIds[0], response).catch(() => undefined);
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
