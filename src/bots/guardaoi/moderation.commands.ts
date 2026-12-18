import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { ActionType, TelegramUser } from '../../core/api/types';
import { CommandCall, CommandHandler, registerAction } from '../../core/telegram/commands';
import { esc, formatDateTime, fullName, mention, mentionPerson, mentionUser, messageLink } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, deleteQuietly, editHtml, keyboard, repliedMessage, replyHtml, requirePrivate, sendExtra, threadOf, toUser } from '../../core/telegram/message';
import { requireGroup } from './groups';
import { actionLogText, detailsLink, fillTemplate, lift, LogDetails, punish, undoBanKeyboard } from './moderation.actions';
import { isChatAdmin, memberStatus } from './permissions';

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
    const target = targetOf(call);
    if (!target) return replyHtml(ctx, `❌ Por favor, responda à mensagem do usuário que deseja ${verb}.`);
    const { user } = target;
    if (user.id === ctx.botInfo.id || isChatAdmin(await memberStatus(ctx.telegram, group.chatId, user.id))) {
      return replyHtml(ctx, '❌ Não é possível punir administradores do grupo.');
    }
    const { hours, reason } = type === 'warn' ? { hours: undefined, reason: target.rest } : parseDuration(target.rest);
    const original = call.message.reply_to_message;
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
    const text = type === 'ban' || result.escalation?.type === 'ban' ? banText
      : type === 'mute'
        ? `🔇 ${name} foi silenciado ${result.action.expiresAt ? `até ${formatDateTime(result.action.expiresAt)}` : 'por tempo indeterminado'}.\nMotivo: ${esc(result.action.reason)}${detailsLink(result.log)}`
        : fillTemplate(group.config.messages.warn, { username: name, warns: result.warnCount, limit: result.warnLimit, reason: esc(result.action.reason) })
          + (result.escalation ? '\n🔇 Esta foi a última advertência: a pessoa foi silenciada.' : '') + detailsLink(result.log);
    await ctx.telegram.sendMessage(group.chatId, text, sendExtra({ threadId: threadOf(call.message) }));
  };

  const revoke = (type: 'ban' | 'mute', missing: string, done: string): CommandHandler => async (ctx, call) => {
    const group = await requireGroup(ctx, runtime);
    if (!group) return;
    const target = targetOf(call);
    if (!target) return replyHtml(ctx, missing);
    await runtime.revoke(type, target.user.id, ctx.from!.id, group.chatId);
    const failed = await lift(ctx.telegram, type, target.user.id, [group.chatId]);
    if (failed.length) return replyHtml(ctx, '❌ O Telegram recusou a operação. Verifique se tenho permissões adequadas.');
    const name = mention(target.user.id, fullName(target.user));
    await sendLog(ctx.telegram, runtime, 'liberacao',
      `${type === 'ban' ? '#UNBAN' : '#UNMUTE'} 🔓\n\n<b>👤 Usuário:</b> ${name}\n<b>🆔 ID:</b> <code>${target.user.id}</code>\n<b>📋 Grupo:</b> ${esc(group.name)}\n<b>👮 Por:</b> ${mentionUser(toUser(ctx.from!))}`);
    await replyHtml(ctx, `✅ <b>${done}</b>\n\n👤 <b>Usuário:</b> ${name}\n📋 <b>Grupo:</b> ${esc(group.name)}\n👮 <b>Por:</b> ${mentionUser(toUser(ctx.from!))}`);
  };

  return {
    ban: apply('ban', 'banir'),
    mute: apply('mute', 'silenciar'),
    warn: apply('warn', 'advertir'),
    unban: revoke('ban', '⚠️ Responda à mensagem do usuário ou informe o ID: <code>/unban 123456789</code>', 'Usuário desbanido com sucesso!'),
    unmute: revoke('mute', '⚠️ Por favor, responda à mensagem do usuário que deseja reativar.', 'Usuário reativado com sucesso!'),

    editban: async (ctx, { args }) => {
      if (!await requirePrivate(ctx)) return;
      const match = /^(\d+)\s+([\s\S]+)$/.exec(args);
      if (!match) {
        return replyHtml(ctx, '❌ <b>Uso incorreto!</b>\n\n<b>Formato:</b> /editban [log_id] [novo motivo]\n\n<b>Exemplo:</b>\n<code>/editban 12345 Spam de links maliciosos</code>\n\n<i>O Log ID aparece no fim da mensagem publicada no tópico de ban.</i>');
      }
      const logId = Number(match[1]);
      const found = await runtime.actionByLog(logId);
      if (!found) return replyHtml(ctx, '❌ <b>Nenhum ban encontrado com este Log ID.</b>\n\nConfira o número no fim da mensagem do tópico de ban.');
      const { action, user } = found;
      const updated = await runtime.updateAction(action.id, { reason: match[2].trim().slice(0, 500) });
      const channel = await runtime.channel('log:ban', 'log');
      const group = (await runtime.communities()).find((item) => item.id === updated.groupId);
      const details: LogDetails = {
        userId: user.telegramId!, name: user.name, username: user.username, by: updated.moderator ?? 'Sistema', note: `\n<i>✏️ Editado por ${esc(ctx.from!.username ?? ctx.from!.first_name)}</i>` };
      const edited = channel && await ctx.telegram.editMessageText(channel.chatId, logId, undefined, actionLogText(updated, details, logId), {
        parse_mode: 'HTML', reply_markup: updated.status === 'active' ? undoBanKeyboard(user.telegramId!, group?.chatId ?? 0) : undefined }).then(() => true, () => false);
      await replyHtml(ctx, `✅ <b>Motivo do ban atualizado!</b>\n\n<b>👤 Usuário:</b> ${mentionPerson(user)}\n<b>📋 Grupo:</b> ${esc(updated.groupName ?? 'Todos')}\n\n<b>📝 Motivo anterior:</b>\n${esc(action.reason)}\n\n<b>📝 Novo motivo:</b>\n${esc(updated.reason)}`
        + (edited ? '' : '\n\n⚠️ A mensagem original do log não pôde ser editada.'));
    },

    blacklist: async (ctx, { args, message }) => {
      const replied = message.reply_to_message;
      if (!args && !replied) {
        const entries = await runtime.blacklist();
        const list = entries.slice(0, 80).map((entry) => `• <code>${esc(entry.pattern)}</code>${entry.reason ? ` - ${esc(entry.reason)}` : ''}`).join('\n');
        return replyHtml(ctx, `🚫 <b>Lista negra</b> (${entries.length})\n\n${list || '<i>Vazia.</i>'}\n\n<b>Incluir:</b> <code>/blacklist [link] [motivo]</code>, ou responda a uma mensagem com o link.\n<b>Remover:</b> <code>/rmblacklist [link]</code>`);
      }
      const fromReply = extractLinks(replied?.text ?? replied?.caption ?? '');
      const [first, ...words] = args.split(/\s+/);
      const patterns = fromReply.length ? fromReply : first ? [first] : [];
      const reason = (fromReply.length ? args : words.join(' ')) || 'Link proibido';
      if (!patterns.length) return replyHtml(ctx, '❌ Não encontrei nenhum link nessa mensagem.');
      for (const pattern of patterns) await runtime.block(pattern, ctx.from!.id, reason);
      await replyHtml(ctx, `✅ Incluído na lista negra:\n${patterns.map((pattern) => `• <code>${esc(pattern)}</code>`).join('\n')}\n<b>Motivo:</b> ${esc(reason)}`);
    },

    rmblacklist: async (ctx, { args }) => {
      if (!args) return replyHtml(ctx, '❌ Use: <code>/rmblacklist [link]</code>');
      await runtime.unblock(args);
      await replyHtml(ctx, `✅ <code>${esc(args)}</code> saiu da lista negra.`);
    },
  };
}

export const extractLinks = (text: string): string[] => [...new Set(text.match(/https?:\/\/\S+|t\.me\/\S+|@[a-zA-Z0-9_]{5,}/gi) ?? [])];

export function registerModerationButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^unban_(\d+)_(-?\d+)$/, 'admin', async (ctx, [, user, chat]) => {
    const groups = await runtime.groups();
    const chatIds = Number(chat) ? [Number(chat)] : groups.map((group) => group.chatId);
    await runtime.revoke('ban', Number(user), ctx.from!.id, Number(chat) || undefined);
    if ((await lift(ctx.telegram, 'ban', Number(user), chatIds)).length === chatIds.length) {
      return ctx.answerCbQuery('❌ Erro ao desbanir usuário. Verifique se tenho permissões adequadas.', { show_alert: true });
    }
    const message = ctx.callbackQuery?.message;
    const original = message && 'text' in message ? message.text : '';
    await editHtml(ctx, `${esc(original)}\n\n✅ <b>DESBANIDO</b> por ${mentionUser(toUser(ctx.from!))} em ${formatDateTime(new Date())}`, keyboard([[button('✅ Desbanido', 'already_unbanned')]]));
    await ctx.answerCbQuery('✅ Usuário desbanido com sucesso!');
  });
  bot.action('already_unbanned', (ctx) => ctx.answerCbQuery('ℹ️ Este usuário já foi desbanido.'));
}
