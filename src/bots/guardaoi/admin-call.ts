import { Context, Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Community, Extra, TelegramUser } from '../../core/api/types';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { mediaSource } from '../../core/telegram/customCommands';
import { esc, fullName, mentionUser } from '../../core/telegram/html';
import { button, deleteQuietly, IncomingMessage, keyboard, repliedMessage, sendExtra, threadOf, toUser } from '../../core/telegram/message';
import { renderTemplate, sendTemplate } from '../../core/telegram/templates';
import { cancelReport, openReport } from './ban-votes';
import { requireGroup } from './groups';
import { banNotice, DEFAULT_REASON, DIRECT_BAN, punish, Suspect, suspectOf } from './moderation.actions';
import { isChatAdmin, isMember, memberStatus } from './permissions';

/** `#adm`, `#admin`, `/adm` e `/admin` dão a mesma resposta: o texto cadastrado em `#adm`. */
export const ADMIN_CALLS = ['adm', 'admin'];
const DEFAULT_TEXT = '🚨 Administradores, alguém pediu ajuda aqui.';
const NO_VOTE = '0';

const callButtons = (reporterId: number, suspect: Suspect, voteId: string) => [
  [button('🚫 Banir', `adm_ban_${suspect.user.id}_${suspect.messageId}_${voteId}`), button('✖️ Cancelar', `adm_no_${reporterId}_${voteId}`)]];

/** Responde com o texto cadastrado. Quando o chamado aponta uma pessoa, acrescenta os botões e leva o caso ao Clubinho. */
export async function callAdmins(ctx: Context, runtime: BotRuntime, group: Community, message: IncomingMessage, extra: Extra | undefined): Promise<void> {
  const { telegram } = ctx;
  const reporter = toUser(message.from!);
  const replied = repliedMessage(message);
  const found = await suspectOf(ctx, group, replied);
  const status = found && found.user.id !== reporter.id ? await memberStatus(telegram, group.chatId, found.user.id) : null;
  // Sem resposta do Telegram o botão ainda ajuda: quem banir confere de novo.
  const suspect = found && status && !isChatAdmin(status) && status !== 'kicked' ? found : null;

  const person: TelegramUser = found?.user ?? toUser(replied?.from ?? message.from!);
  const { html, buttons } = renderTemplate(extra?.text || (extra?.telegramFileId ? '' : DEFAULT_TEXT), {
    user: mentionUser(person), username: person.username ? `@${person.username}` : esc(fullName(person)), userid: person.id });
  const media = extra?.mediaType && extra.telegramFileId ? { type: extra.mediaType, fileId: await mediaSource(extra.telegramFileId) } : null;
  const withCall = (voteId: string) => [...buttons, ...(suspect ? callButtons(reporter.id, suspect, voteId) : [])];
  // A equipe é chamada antes de tudo: uma falha na votação não atrasa nem cala o aviso.
  const sent = await sendTemplate(telegram, group.chatId, { html, buttons: withCall(NO_VOTE), media }, { replyTo: (replied ?? message).message_id, threadId: threadOf(message) });
  if (!suspect || !isMember(status!)) return;
  const vote = await openReport(telegram, runtime, group, reporter, suspect);
  if (vote) await telegram.editMessageReplyMarkup(group.chatId, sent.message_id, undefined, keyboard(withCall(vote.id))).catch(() => undefined);
}

export const findAdminExtra = (extras: Extra[]): Extra | undefined =>
  ADMIN_CALLS.map((keyword) => extras.find((item) => item.keyword === keyword)).find(Boolean);

export function adminCallCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    adm: async (ctx, { message }) => {
      const group = await requireGroup(ctx, runtime);
      if (group) await callAdmins(ctx, runtime, group, message, findAdminExtra(await runtime.extras()));
    },
  };
}

export function registerAdminCallButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^adm_ban_(\d+)_(\d+)_([0-9a-f]{12}|0)$/, 'community', async (ctx, [, user, reported, voteId], context) => {
    const alert = (text: string) => ctx.answerCbQuery(text.slice(0, 200), { show_alert: true });
    // A mesma regra do /ban: direto, só o Super Admin.
    if (context.role !== 'owner') {
      return alert(context.role ? DIRECT_BAN : '🚫 Só um Super Admin pode banir por aqui. Se você é do Clubinho, vote no grupo do Clubinho.');
    }
    const { telegram } = ctx;
    const group = await runtime.community(ctx.chat!.id);
    if (!group) return alert('❌ Este grupo não está registrado.');
    const userId = Number(user);
    const callMessage = ctx.callbackQuery!.message as IncomingMessage | undefined;
    const status = await memberStatus(telegram, group.chatId, userId);
    if (status === 'unknown') return alert('⏳ O Telegram não respondeu. Tente novamente em instantes.');
    if (isChatAdmin(status)) return alert('❌ Não é possível punir administradores do grupo.');
    if (status === 'kicked') {
      await deleteQuietly(telegram, group.chatId, callMessage?.message_id);
      return alert('ℹ️ Esta pessoa já foi banida.');
    }
    const admin = toUser(ctx.from!);
    const person = await telegram.getChatMember(group.chatId, userId).then((member) => toUser(member.user), () => ({ id: userId } as TelegramUser));
    const result = await punish(telegram, runtime, { type: 'ban', user: person, chatId: group.chatId, moderatorId: admin.id, source: 'manual', reason: DEFAULT_REASON },
      { userId, name: fullName(person), username: person.username, by: admin.username ? `@${admin.username}` : fullName(admin), note: '<b>• Origem:</b> chamado aos administradores' });
    if (result.failed) return alert('❌ O Telegram recusou o banimento. Verifique minhas permissões.');
    await deleteQuietly(telegram, group.chatId, Number(reported));
    await deleteQuietly(telegram, group.chatId, callMessage?.message_id);
    await telegram.sendMessage(group.chatId, banNotice(group, person, result), sendExtra({ threadId: threadOf(callMessage) }));
    if (voteId !== NO_VOTE) await cancelReport(telegram, runtime, voteId, { status: 'cancelled', reason: 'A equipe já baniu a pessoa.' });
  });

  registerAction(bot, runtime, /^adm_no_(\d+)_([0-9a-f]{12}|0)$/, 'community', async (ctx, [, reporter, voteId], context) => {
    const userId = ctx.from!.id;
    if (!context.role && userId !== Number(reporter)) return ctx.answerCbQuery('⛔ Só a equipe ou quem fez o chamado pode cancelar.', { show_alert: true });
    if (voteId !== NO_VOTE) {
      // Depois do primeiro voto a API recusa a desistência de quem chamou (403), e o chamado continua.
      await cancelReport(ctx.telegram, runtime, voteId, context.role ? { status: 'vetoed', moderatorId: userId } : { status: 'cancelled', requesterId: userId });
    }
    await deleteQuietly(ctx.telegram, ctx.chat!.id, ctx.callbackQuery!.message?.message_id);
    await ctx.answerCbQuery('✖️ Chamado cancelado.');
  });
}
