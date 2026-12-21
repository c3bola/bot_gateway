import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { ActionType, TelegramUser } from '../../core/api/types';
import { CommandCall, CommandHandler, registerAction } from '../../core/telegram/commands';
import { commonValues, sendResponse } from '../../core/telegram/customCommands';
import { esc, formatDateTime, fullName, mention, mentionUser, messageLink } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, deleteQuietly, editHtml, keyboard, repliedMessage, replyHtml, sendExtra, threadOf, toUser } from '../../core/telegram/message';
import { requireGroup } from './groups';
import { requestBanVote } from './ban-votes';
import { detailsLink, fillTemplate, LogDetails, punish, releasePerson, warnResponse } from './moderation.actions';
import { isChatAdmin, memberStatus } from './permissions';

export const DIRECT_BAN = '🚫 Só um Super Admin pode banir diretamente.\n\nUse /mute ou /warn, ou peça a um membro do Clubinho que responda à mensagem com /ban para abrir uma votação.';
const DEFAULT_REASON = 'Violação das regras do grupo';
const UNITS: Record<string, number> = { m: 1 / 60, h: 1, d: 24 };

/** `/mute 2h spam` silencia por duas horas. A API trabalha com horas inteiras, então minutos são arredondados para cima. */
export function parseDuration(args: string): { hours?: number; reason: string } {
  const match = /^(\d{1,4})\s*([mhd])\b\s*/i.exec(args);
  if (!match || !Number(match[1])) return { reason: args };
  return { hours: Math.min(8784, Math.max(1, Math.ceil(Number(match[1]) * UNITS[match[2].toLowerCase()]))), reason: args.slice(match[0].length) };
}

/** Pessoa respondida ou informada pelo ID no primeiro argumento. */
function targetOf({ message, args }: CommandCall): { user: TelegramUser; rest: string } | null {
  const replied = repliedMessage(message)?.from;
  if (replied) return { user: toUser(replied), rest: args };
  const match = /^(\d{5,15})\b\s*/.exec(args);
  return match ? { user: { id: Number(match[1]) }, rest: args.slice(match[0].length) } : null;
}

export function moderationCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  const apply = (type: ActionType, verb: string): CommandHandler => async (ctx, call) => {
    const group = await requireGroup(ctx, runtime);
    if (!group) return;
    // Banir direto é só do Super Admin da aplicação, e a API confere. A equipe que assina o Clubinho pede a votação como qualquer membro.
    if (type === 'ban' && call.context.role !== 'owner') {
      if (call.context.isSubscriber && group.config.banVote.status) return requestBanVote(ctx, runtime, group, call.message);
      return replyHtml(ctx, DIRECT_BAN);
    }
    const target = targetOf(call);
    if (!target) return replyHtml(ctx, `❌ Por favor, responda à mensagem do usuário que deseja ${verb}.`);
    const { user } = target;
    const status = await memberStatus(ctx.telegram, group.chatId, user.id);
    if (status === 'unknown') return replyHtml(ctx, '⏳ O Telegram não respondeu quem é esta pessoa no grupo. Tente novamente em instantes.');
    if (user.id === ctx.botInfo.id || isChatAdmin(status)) return replyHtml(ctx, '❌ Não é possível punir administradores do grupo.');
    const { hours, reason } = type === 'warn' ? { hours: undefined, reason: target.rest } : parseDuration(target.rest);
    const original = repliedMessage(call.message);
    const details: LogDetails = {
      userId: user.id, name: fullName(user), username: user.username, by: ctx.from!.username ? `@${ctx.from!.username}` : fullName(toUser(ctx.from!)),
      originalText: original?.text ?? original?.caption };
    const result = await punish(ctx.telegram, runtime, {
      type, user, chatId: group.chatId, moderatorId: ctx.from!.id, source: 'manual', reason: (reason || DEFAULT_REASON).slice(0, 500), durationHours: hours }, details);

    await deleteQuietly(ctx.telegram, group.chatId, call.message.message_id);
    if (type === 'ban') await deleteQuietly(ctx.telegram, group.chatId, original?.message_id);
    if (result.failed) return ctx.telegram.sendMessage(group.chatId, '❌ O Telegram recusou a punição. Verifique se tenho permissões adequadas.', sendExtra({ threadId: threadOf(call.message) }));

    const name = mention(user.id, fullName(user));
    const banLog = result.log ? `\nConfira detalhes da bananada <a href="${messageLink(result.log.chatId, result.log.messageId)}">aqui</a>` : '';
    const banText = fillTemplate(group.config.messages.ban || '🚫 {{username}} foi banido.', { username: name, reason: esc(result.action.reason) }) + banLog;
    if (type === 'warn' && result.escalation?.type !== 'ban') {
      const response = await warnResponse(runtime, group, { username: name, warns: result.warnCount, limit: result.warnLimit, reason: esc(result.action.reason) },
        (result.escalation ? '\n🔇 Esta foi a última advertência: a pessoa foi silenciada.' : '') + detailsLink(result.log), commonValues(ctx, call.context));
      return sendResponse(ctx.telegram, group.chatId, response, { threadId: threadOf(call.message) });
    }
    const text = type === 'ban' || result.escalation?.type === 'ban' ? banText
      : `🔇 ${name} foi silenciado ${result.action.expiresAt ? `até ${formatDateTime(result.action.expiresAt)}` : 'por tempo indeterminado'}.\nMotivo: ${esc(result.action.reason)}${detailsLink(result.log)}`;
    const everywhere = result.clubSuspended ? '\n⭐ Membro do Clubinho: a punição vale em todos os grupos e os benefícios estão suspensos.' : '';
    await ctx.telegram.sendMessage(group.chatId, text + everywhere, sendExtra({ threadId: threadOf(call.message) }));
  };

  const revoke = (type: 'ban' | 'mute', missing: string, done: string): CommandHandler => async (ctx, call) => {
    const group = await requireGroup(ctx, runtime);
    if (!group) return;
    const target = targetOf(call);
    if (!target) return replyHtml(ctx, missing);
    const { released, failed } = await releasePerson(ctx.telegram, runtime, type, target.user.id, ctx.from!.id, group.chatId);
    if (!released) return replyHtml(ctx, '❌ O Telegram recusou a operação, então a punição continua. Verifique se tenho permissões adequadas.');
    const name = mention(target.user.id, fullName(target.user));
    await sendLog(ctx.telegram, runtime, 'liberacao',
      `${type === 'ban' ? '#UNBAN' : '#UNMUTE'} 🔓\n\n<b>👤 Usuário:</b> ${name}\n<b>🆔 ID:</b> <code>${target.user.id}</code>\n<b>📋 Grupo:</b> ${esc(group.name)}\n<b>👮 Por:</b> ${mentionUser(toUser(ctx.from!))}`,
      undefined, { outcome: 'reverted', chatId: group.chatId, actorId: ctx.from!.id, targetId: target.user.id });
    await replyHtml(ctx, `✅ <b>${done}</b>\n\n👤 <b>Usuário:</b> ${name}\n📋 <b>Grupo:</b> ${esc(group.name)}\n👮 <b>Por:</b> ${mentionUser(toUser(ctx.from!))}`
      + (failed.length ? `\n⚠️ ${failed.length} grupo(s) não responderam. Repita o comando para tentar de novo.` : ''));
  };

  return {
    ban: apply('ban', 'banir'),
    mute: apply('mute', 'silenciar'),
    warn: apply('warn', 'advertir'),
    unban: revoke('ban', '⚠️ Responda à mensagem do usuário ou informe o ID: <code>/unban 123456789</code>', 'Usuário desbanido com sucesso!'),
    unmute: revoke('mute', '⚠️ Por favor, responda à mensagem do usuário que deseja reativar.', 'Usuário reativado com sucesso!'),
  };
}

export const extractLinks = (text: string): string[] => [...new Set(text.match(/https?:\/\/\S+|t\.me\/\S+|@[a-zA-Z0-9_]{5,}/gi) ?? [])];

export function registerModerationButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^unban_(\d+)_(-?\d+)$/, { command: 'unban', chatId: (match) => Number(match[2]) || undefined }, async (ctx, [, user, chat]) => {
    if (!(await releasePerson(ctx.telegram, runtime, 'ban', Number(user), ctx.from!.id, Number(chat) || undefined)).released) {
      return ctx.answerCbQuery('❌ Erro ao desbanir usuário. Verifique se tenho permissões adequadas.', { show_alert: true });
    }
    const message = ctx.callbackQuery?.message;
    const original = message && 'text' in message ? message.text : '';
    await editHtml(ctx, `${esc(original)}\n\n✅ <b>DESBANIDO</b> por ${mentionUser(toUser(ctx.from!))} em ${formatDateTime(new Date())}`, keyboard([[button('✅ Desbanido', 'already_unbanned')]]));
    await ctx.answerCbQuery('✅ Usuário desbanido com sucesso!');
  });
  bot.action('already_unbanned', (ctx) => ctx.answerCbQuery('ℹ️ Este usuário já foi desbanido.'));
}
