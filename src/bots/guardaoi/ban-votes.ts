import { Context, Telegraf, Telegram } from 'telegraf';
import type { ChatPermissions, InlineKeyboardMarkup } from 'telegraf/types';
import { ApiError } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { BanVote, Channel, Community, TelegramUser } from '../../core/api/types';
import { demoteIn } from '../../core/telegram/clubTitle';
import { describeError, registerAction } from '../../core/telegram/commands';
import { esc, formatDateTime, fullName, mentionPerson, mentionUser, messageLink } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, deleteQuietly, IncomingMessage, isPermanent, keyboard, repliedMessage, replyHtml, sendExtra, threadOf, toUser, withRetry } from '../../core/telegram/message';
import { carryOut, punish, Suspect, suspectOf } from './moderation.actions';
import { isChatAdmin, isMember, memberStatus, release, restrict, SILENCED } from './permissions';
import { rulesChannel } from './rules';

const TOPIC = 'clube:votacao';
const TOPIC_NAME = '🗳️ Votações';
/** O Telegram só solta a pessoa sozinho se o bot não conseguir fazê-lo antes. */
const MARGIN_MS = 90_000;
const PERMISSION_FIELDS = [
  'can_send_messages', 'can_send_audios', 'can_send_documents', 'can_send_photos', 'can_send_videos', 'can_send_video_notes', 'can_send_voice_notes',
  'can_send_polls', 'can_send_other_messages', 'can_add_web_page_previews', 'can_change_info', 'can_invite_users', 'can_pin_messages', 'can_manage_topics',
] as const;

interface PriorPermissions { permissions: ChatPermissions; until: number }

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 300);

// ---- Tópico ----

/** Grupo e tópico das votações. Na primeira vez, cria o tópico no grupo do Clubinho e o registra para as próximas. */
async function votingTopic(telegram: Telegram, runtime: BotRuntime): Promise<Channel | null> {
  const saved = await runtime.channel(TOPIC);
  if (saved) return saved;
  const club = (await runtime.communities()).find((group) => group.isVip && group.type !== 'channel');
  if (!club) return null;
  const topic = club.isForum ? await withRetry(() => telegram.createForumTopic(club.chatId, TOPIC_NAME)) : null;
  if (topic) await runtime.seenTopic({ chatId: club.chatId, threadId: topic.message_thread_id, name: TOPIC_NAME }).catch(() => undefined);
  return runtime.saveChannel(TOPIC, club.chatId, topic?.message_thread_id);
}

// ---- Textos ----

/** Chamado aos administradores: ninguém pediu votação, então o texto pede para conferir antes de votar. */
const reportText = (runtime: BotRuntime, vote: BanVote, rulesUrl: string | null, status?: string): string => [
  '🚨 <b>Chamaram os administradores</b>', '',
  `${mentionPerson(vote.author)} chamou a equipe em <b>${esc(vote.groupName)}</b> e pode ser uma infração.`,
  'ℹ️ <b>Ninguém pediu uma votação:</b> este é um aviso para o Clubinho conferir.', '',
  `👤 <b>Pessoa:</b> ${mentionPerson(vote.target)} (${runtime.userTag(vote.target.telegramId, vote.chatId)})`, ...(vote.text ? [`💬 <b>Mensagem:</b> <i>${esc(vote.text)}</i>`] : []),
  `🔗 <a href="${messageLink(vote.chatId, vote.messageId)}">Ver a mensagem denunciada</a>`, ...(rulesUrl ? [`📜 <a href="${esc(rulesUrl)}">Regras da comunidade</a>`] : []), '',
  status ?? `Verifique e, se for algo contra as regras, use o botão para votar.\n⏳ Até ${formatDateTime(vote.expiresAt)} · são necessários <b>${vote.required} votos</b>. A pessoa não foi silenciada.`,
].join('\n');

const describeVote = async (telegram: Telegram, runtime: BotRuntime, vote: BanVote, status?: string): Promise<string> => vote.kind === 'report'
  ? reportText(runtime, vote, (await rulesChannel(telegram, runtime).catch(() => null))?.url ?? null, status) : voteText(runtime, vote, status);

const voteText = (runtime: BotRuntime, vote: BanVote, status?: string): string => [
  '🗳️ <b>Votação de banimento</b>', '',
  `👤 <b>Pessoa:</b> ${mentionPerson(vote.target)} (${runtime.userTag(vote.target.telegramId, vote.chatId)})`, `💬 <b>Grupo:</b> ${esc(vote.groupName)}`, `🙋 <b>Pedido por:</b> ${mentionPerson(vote.author)}`,
  ...(vote.text ? [`📜 <b>Mensagem:</b> <i>${esc(vote.text)}</i>`] : []), `🔗 <a href="${messageLink(vote.chatId, vote.messageId)}">Ver no grupo</a>`, '',
  status ?? `⏳ Até ${formatDateTime(vote.expiresAt)} · são necessários <b>${vote.required} votos</b> além de quem pediu.\nA pessoa fica silenciada até o fim da votação.`,
].join('\n');

const voteButton = (vote: BanVote) => button(`🚫 Votar pelo banimento (${Math.min(vote.count, vote.required)}/${vote.required})`, `vb_yes_${vote.id}`);
const topicKeyboard = (vote: BanVote): InlineKeyboardMarkup => keyboard([[voteButton(vote)], [button(vote.kind === 'report' ? '🛡️ Encerrar (equipe)' : '🛡️ Vetar (equipe)', `vb_veto_${vote.id}_${vote.chatId}`)]]);

// ---- Silêncio temporário ----

/** Silencia até o prazo. Quem já estava mudo fica como está; quem tinha outra restrição a recebe de volta no fim. */
async function mute(telegram: Telegram, runtime: BotRuntime, vote: BanVote): Promise<void> {
  const userId = vote.target.telegramId!;
  const member = await withRetry(() => telegram.getChatMember(vote.chatId, userId));
  let prior: PriorPermissions | null = null;
  if (member.status === 'restricted') {
    if (!member.can_send_messages) return;
    prior = { permissions: Object.fromEntries(PERMISSION_FIELDS.map((field) => [field, Boolean((member as unknown as Record<string, unknown>)[field])])), until: member.until_date };
  }
  // Grava a intenção antes: se o bot cair logo depois, a rotina sabe o que desfazer.
  await runtime.updateBanVote(vote.id, { restricted: true, priorPermissions: prior });
  try {
    await demoteIn(telegram, vote.chatId, userId);
    await restrict(telegram, vote.chatId, userId, SILENCED, new Date(Date.parse(vote.expiresAt) + MARGIN_MS).toISOString());
  } catch (error) {
    if (isPermanent(error)) await runtime.banVoteRestored(vote.id);
    throw error;
  }
}

/** Desfaz só o silêncio desta votação. Outra punição em vigor, um banimento ou a saída da pessoa encerram o assunto. */
async function unmute(telegram: Telegram, runtime: BotRuntime, vote: BanVote): Promise<void> {
  if (!vote.restricted) return;
  const userId = vote.target.telegramId!;
  if (vote.releasable) {
    const status = await memberStatus(telegram, vote.chatId, userId);
    if (status === 'unknown') return;
    if (status === 'restricted') {
      const prior = vote.priorPermissions as PriorPermissions | null;
      const isCurrent = prior && (!prior.until || prior.until * 1000 > Date.now() + 60_000);
      try {
        await (isCurrent
          ? withRetry(() => telegram.restrictChatMember(vote.chatId, userId, { permissions: prior.permissions, use_independent_chat_permissions: true, until_date: prior.until || undefined }))
          : release(telegram, vote.chatId, userId));
      } catch (error) {
        // Sem confirmação, a marca continua e a rotina tenta de novo.
        if (!isPermanent(error)) return;
      }
    }
  }
  await runtime.banVoteRestored(vote.id);
}

// ---- Abertura ----

/** `/ban` de um assinante em resposta a uma mensagem: pede a votação, sem punir ninguém diretamente. */
export async function requestBanVote(ctx: Context, runtime: BotRuntime, group: Community, message: IncomingMessage): Promise<unknown> {
  const { telegram } = ctx;
  const replied = repliedMessage(message);
  const say = (text: string) => replyHtml(ctx, text);
  if (!replied) return say('🗳️ Para pedir uma votação, responda com /ban à mensagem da pessoa.');
  const suspect = await suspectOf(ctx, group, replied);
  if (!suspect) return say('❌ Não é possível votar contra bots, canais ou administradores.\n\n💡 Responda à mensagem da própria pessoa ou à de boas-vindas dela.');
  const author = toUser(message.from!);
  const target = suspect.user;

  let topic: Channel | null;
  try {
    topic = await votingTopic(telegram, runtime);
  } catch (error) {
    await sendLog(telegram, runtime, 'erro', `⚠️ <b>Tópico de votação não criado</b>\n\nO bot precisa ser administrador do grupo do Clubinho e poder gerenciar tópicos.\n<code>${esc(describe(error))}</code>`, undefined, { outcome: 'failed', chatId: group.chatId });
    return say('⚠️ Não consegui preparar a votação. A equipe já foi avisada.');
  }
  if (!topic) {
    await sendLog(telegram, runtime, 'erro', '⚠️ <b>Votação sem grupo do Clubinho</b>\n\nAdicione este bot ao grupo do Clubinho como administrador e ligue-o lá pelo painel.', undefined, { outcome: 'failed', chatId: group.chatId });
    return say('⚠️ A votação ainda não está configurada. A equipe já foi avisada.');
  }
  const [authorStatus, targetStatus] = await Promise.all([memberStatus(telegram, topic.chatId, author.id), memberStatus(telegram, group.chatId, target.id)]);
  if (authorStatus === 'unknown' || targetStatus === 'unknown') return say('⏳ O Telegram não respondeu. Tente novamente em instantes.');
  if (!isMember(authorStatus)) return say('⭐ Só quem está no grupo do Clubinho pode pedir uma votação.');
  if (isChatAdmin(targetStatus)) return say('❌ Não é possível votar contra administradores do grupo.');
  if (!isMember(targetStatus)) return say('ℹ️ Esta pessoa não está mais no grupo.');

  if (await settleConflict(ctx, runtime, group, message, suspect)) return;

  const { vote, voterIds } = await runtime.createBanVote({
    author, target, chatId: group.chatId, messageId: suspect.messageId, text: suspect.text });
  try {
    await mute(telegram, runtime, vote);
  } catch (error) {
    await abort(telegram, runtime, vote, 'O silêncio temporário não foi aplicado.', error);
    return say('❌ Não consegui silenciar a pessoa, então a votação não foi aberta. Chame um administrador.');
  }
  const opened = await publish(telegram, runtime, vote, topic);
  if (!opened) return say('❌ Não consegui publicar a votação no grupo do Clubinho. O silêncio foi desfeito e a equipe foi avisada.');

  await telegram.sendMessage(group.chatId,
    `🗳️ ${mentionUser(target)} está em silêncio até ${formatDateTime(opened.expiresAt)}, enquanto o Clubinho decide se a pessoa sai do grupo.`,
    sendExtra({ threadId: threadOf(message) })).catch(() => undefined);
  await sendLog(telegram, runtime, 'votacao',
    `#VOTACAO 🗳️ <b>Votação aberta</b>\n\n<b>👤 Pessoa:</b> ${mentionUser(target)}\n<b>🆔 ID:</b> ${runtime.userTag(target.id, group.chatId)}\n<b>📋 Grupo:</b> ${esc(group.name)}\n<b>🙋 Pedido por:</b> ${mentionUser(author)}\n<b>⏳ Até:</b> ${formatDateTime(opened.expiresAt)}`,
    undefined, { outcome: 'pending', chatId: group.chatId, actorId: author.id, targetId: target.id, reference: vote.id });
  await notifyVoters(ctx, runtime, opened, voterIds);
}

/** Entre dois assinantes não há votação: os dois ficam em silêncio até a equipe resolver no atendimento. */
async function settleConflict({ telegram, me }: Context, runtime: BotRuntime, group: Community, message: IncomingMessage, suspect: Suspect): Promise<boolean> {
  const people = [toUser(message.from!), suspect.user];
  const { isConflict, outcomes } = await runtime.clubConflict(people[0], people[1], group.chatId);
  if (!isConflict) return false;
  const refused: string[] = [];
  for (const [index, outcome] of outcomes.entries()) {
    const person = people[index];
    const other = people[1 - index];
    const { failed } = await carryOut(telegram, runtime, outcome, { chatId: group.chatId }, {
      userId: person.id, name: fullName(person), username: person.username, by: 'Sistema',
      note: `<b>• Denúncia:</b> ${index ? 'recebida de' : 'feita contra'} ${mentionUser(other)}`,
      originalText: index ? suspect.text ?? undefined : undefined,
    });
    if (failed) refused.push(mentionUser(person));
  }
  await telegram.sendMessage(group.chatId,
    `⚖️ ${people.map(mentionUser).join(' e ')}: como os dois são do Clubinho, a denúncia vai para a equipe. Até ela ser resolvida, os dois ficam em silêncio e com os benefícios suspensos.\n\n🎫 Falem com a equipe pelo /atendimento, no privado do bot.${refused.length ? `\n\n⚠️ Não consegui silenciar: ${refused.join(', ')}.` : ''}`,
    sendExtra({ threadId: threadOf(message), markup: keyboard([[{ text: '🎫 Abrir atendimento', url: `https://t.me/${me}` }]]) })).catch(() => undefined);
  return true;
}

/**
 * Alguém chamou os administradores: leva o caso ao tópico das votações para o Clubinho conferir. Não silencia ninguém nem escreve no
 * privado dos votantes. Nulo quando não há votação neste grupo ou para este caso; o chamado à equipe não depende disto.
 */
export async function openReport(telegram: Telegram, runtime: BotRuntime, group: Community, author: TelegramUser, suspect: Suspect): Promise<BanVote | null> {
  if (!group.config.banVote.status || group.isVip) return null;
  try {
    const topic = await votingTopic(telegram, runtime);
    if (!topic) return null;
    const { isNew, vote } = await runtime.createBanVote({
      author, target: suspect.user, chatId: group.chatId, messageId: suspect.messageId, text: suspect.text, kind: 'report' });
    if (!isNew) return vote;
    const opened = await publish(telegram, runtime, vote, topic);
    if (opened) await sendLog(telegram, runtime, 'votacao',
      `#CHAMADO 🚨 <b>Clubinho avisado</b>\n\n<b>👤 Pessoa:</b> ${mentionUser(suspect.user)}\n<b>🆔 ID:</b> ${runtime.userTag(suspect.user.id, group.chatId)}\n<b>📋 Grupo:</b> ${esc(group.name)}\n<b>🙋 Chamado por:</b> ${mentionUser(author)}\n<b>⏳ Até:</b> ${formatDateTime(opened.expiresAt)}`,
      undefined, { outcome: 'pending', chatId: group.chatId, actorId: author.id, targetId: suspect.user.id, reference: vote.id });
    return opened;
  } catch (error) {
    // Limite diário, assinante ou alguém da equipe: a API recusa a votação e só o chamado vale.
    if (!(error instanceof ApiError && error.isUserFacing)) console.error('[Votação] Chamado sem conferência do Clubinho:', describe(error));
    return null;
  }
}

/** A equipe resolveu ou quem chamou desistiu. Uma votação que já terminou não é erro. */
export async function cancelReport(telegram: Telegram, runtime: BotRuntime, voteId: string, outcome: Outcome): Promise<void> {
  const closed = await closeVote(runtime, voteId, outcome);
  if (closed) await conclude(telegram, runtime, closed);
}

async function publish(telegram: Telegram, runtime: BotRuntime, vote: BanVote, channel: Channel): Promise<BanVote | null> {
  const text = await describeVote(telegram, runtime, vote);
  const send = (to: Channel) => withRetry(() => telegram.sendMessage(to.chatId, text, sendExtra({ threadId: to.threadId ?? undefined, markup: topicKeyboard(vote) })));
  let topic = channel;
  try {
    const sent = await send(topic).catch(async (error) => {
      // O tópico foi apagado: cria outro e registra.
      if (!topic.threadId || !/thread not found/i.test(describe(error))) throw error;
      const created = await telegram.createForumTopic(topic.chatId, TOPIC_NAME);
      topic = await runtime.saveChannel(TOPIC, topic.chatId, created.message_thread_id);
      return send(topic);
    });
    return await runtime.updateBanVote(vote.id, { topic: { chatId: topic.chatId, threadId: topic.threadId, messageId: sent.message_id }, open: true });
  } catch (error) {
    await abort(telegram, runtime, vote, 'A votação não foi publicada no grupo do Clubinho.', error);
    return null;
  }
}

/** O privado é um reforço: quem nunca iniciou o bot, ou o bloqueou, vota pelo tópico. */
async function notifyVoters({ telegram }: Context, runtime: BotRuntime, vote: BanVote, voterIds: number[]): Promise<void> {
  const notices: { telegramUserId: number; messageId?: number; error?: string }[] = [];
  for (const telegramUserId of voterIds) {
    notices.push(await withRetry(() => telegram.sendMessage(telegramUserId, voteText(runtime, vote), sendExtra({ markup: keyboard([[voteButton(vote)]]) }))).then(
      (sent) => ({ telegramUserId, messageId: sent.message_id }), (error) => ({ telegramUserId, error: describe(error) })));
  }
  if (notices.length) await runtime.updateBanVote(vote.id, { notices });
}

async function abort(telegram: Telegram, runtime: BotRuntime, vote: BanVote, reason: string, error?: unknown): Promise<void> {
  const closed = await closeVote(runtime, vote.id, { status: 'cancelled', reason });
  if (closed) await unmute(telegram, runtime, closed);
  await sendLog(telegram, runtime, 'erro', `⚠️ <b>Votação cancelada</b>\n\n<b>👤 Pessoa:</b> ${mentionPerson(vote.target)}\n<b>📋 Grupo:</b> ${esc(vote.groupName)}\n<b>Motivo:</b> ${esc(reason)}${error ? `\n<code>${esc(describe(error))}</code>` : ''}`,
    undefined, { outcome: 'failed', chatId: vote.chatId, targetId: vote.target.telegramId, reference: vote.id });
}

// ---- Votos e encerramento ----

type Outcome = Parameters<BotRuntime['closeBanVote']>[1];

/** Nulo quando outra execução já encerrou a votação: quem perdeu a corrida não mexe em mais nada. */
async function closeVote(runtime: BotRuntime, voteId: string, outcome: Outcome): Promise<BanVote | null> {
  return runtime.closeBanVote(voteId, outcome).catch((error) => {
    if (error instanceof ApiError && error.status === 409) return null;
    throw error;
  });
}

const CLOSED: Record<string, (vote: BanVote) => string> = {
  approved: (vote) => `🚫 <b>Pessoa banida</b> com ${vote.count} votos do Clubinho. A revisão é feita pelo atendimento.`,
  expired: (vote) => `⌛ <b>Encerrada sem banimento:</b> ${vote.count} de ${vote.required} votos no prazo.`,
  vetoed: (vote) => `🛡️ <b>${vote.kind === 'report' ? 'Encerrado' : 'Vetada'} pela equipe</b>${vote.closedBy ? ` (${esc(vote.closedBy)})` : ''}.`,
  cancelled: (vote) => `✖️ <b>${vote.kind === 'report' ? 'Encerrado' : 'Cancelada'}:</b> ${esc(vote.closeReason ?? '')}`,
  failed: () => '⚠️ <b>Aprovada, mas o Telegram recusou o banimento.</b> A equipe foi avisada.',
};

/** Encerra os botões no tópico e no privado, desfaz o silêncio quando não houve banimento e registra o desfecho. */
async function conclude(telegram: Telegram, runtime: BotRuntime, vote: BanVote): Promise<void> {
  if (vote.status !== 'approved') await unmute(telegram, runtime, vote);
  const status = CLOSED[vote.status](vote);
  const isReport = vote.kind === 'report';
  const text = await describeVote(telegram, runtime, vote, status);
  const messages = [...(vote.topicChatId && vote.topicMessageId ? [{ chatId: vote.topicChatId, messageId: vote.topicMessageId }] : []),
    ...vote.notices.map((notice) => ({ chatId: notice.telegramUserId, messageId: notice.messageId }))];
  for (const { chatId, messageId } of messages) {
    await withRetry(() => telegram.editMessageText(chatId, messageId, undefined, text, sendExtra({}))).catch(() => undefined);
  }
  // No grupo ninguém foi avisado da conferência de um chamado: só o banimento é notícia lá.
  if (!isReport || vote.status === 'approved') await telegram.sendMessage(vote.chatId, vote.status === 'approved'
    ? `🚫 ${mentionPerson(vote.target)} foi banido por votação do Clubinho (${isReport ? '' : 'pedido mais '}${vote.count} votos). Para pedir revisão, use /atendimento no privado do bot.`
    : `🗳️ A votação sobre ${mentionPerson(vote.target)} terminou sem banimento.`, sendExtra({})).catch(() => undefined);
  await sendLog(telegram, runtime, 'votacao',
    `${isReport ? '#CHAMADO 🚨 <b>Conferência encerrada</b>' : '#VOTACAO 🗳️ <b>Votação encerrada</b>'}\n\n<b>👤 Pessoa:</b> ${mentionPerson(vote.target)}\n<b>📋 Grupo:</b> ${esc(vote.groupName)}\n<b>🗳️ Votos:</b> ${vote.count} de ${vote.required}\n<b>🙋 ${isReport ? 'Chamado' : 'Pedido'} por:</b> ${mentionPerson(vote.author)}\n<b>✅ Aprovaram:</b> ${vote.voters.map(mentionPerson).join(', ') || 'ninguém'}\n<b>Desfecho:</b> ${status}`,
    undefined, { outcome: vote.status === 'approved' ? 'applied' : vote.status === 'failed' ? 'failed' : 'reverted', chatId: vote.chatId, targetId: vote.target.telegramId, reference: vote.id });
}

async function finish(telegram: Telegram, runtime: BotRuntime, vote: BanVote, outcome: Outcome): Promise<void> {
  const closed = await closeVote(runtime, vote.id, outcome);
  if (closed) await conclude(telegram, runtime, closed);
}

/** Confere no Telegram quem ainda está no grupo do Clubinho e se o alvo não virou administrador; a API escolhe um único executor. */
async function tryBan(telegram: Telegram, runtime: BotRuntime, vote: BanVote): Promise<void> {
  const presentIds: number[] = [];
  for (const voterId of vote.voterIds) if (isMember(await memberStatus(telegram, vote.topicChatId!, voterId))) presentIds.push(voterId);
  if (presentIds.length < vote.required) return;
  const status = await memberStatus(telegram, vote.chatId, vote.target.telegramId!);
  if (status === 'unknown') return;
  if (isChatAdmin(status)) return finish(telegram, runtime, vote, { status: 'cancelled', reason: 'A pessoa passou a ser administradora do grupo.' });
  try {
    const { execute, vote: current } = await runtime.executeBanVote(vote.id, presentIds);
    if (execute) await applyBan(telegram, runtime, current);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 403)) throw error;
    await finish(telegram, runtime, vote, { status: 'cancelled', reason: 'A pessoa passou a fazer parte da equipe.' });
  }
}

async function applyBan(telegram: Telegram, runtime: BotRuntime, vote: BanVote): Promise<void> {
  const { telegramId, name, username } = vote.target;
  const result = await punish(telegram, runtime, {
    type: 'ban', user: { id: telegramId! }, chatId: vote.chatId, source: 'vip-vote', reason: `Votação do Clubinho: ${vote.kind === 'report' ? 'chamado' : 'pedido'} de ${vote.author.name} e ${vote.count} votos`.slice(0, 500),
  }, { userId: telegramId!, name, username, by: 'Clubinho (votação)', originalText: vote.text ?? undefined });
  if (!result.failed) await deleteQuietly(telegram, vote.chatId, vote.messageId);
  await finish(telegram, runtime, vote, result.failed ? { status: 'failed', reason: 'O Telegram recusou o banimento.' } : { status: 'approved', actionId: result.action.id });
}

export function registerBanVoteButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^vb_yes_([0-9a-f]{12})$/, 'community', async (ctx, [, id]) => {
    const topic = await runtime.channel(TOPIC);
    const status = topic ? await memberStatus(ctx.telegram, topic.chatId, ctx.from!.id) : 'left';
    if (status === 'unknown') return ctx.answerCbQuery('⏳ O Telegram não respondeu. Tente novamente em instantes.', { show_alert: true });
    if (!isMember(status)) return ctx.answerCbQuery('⭐ Só quem está no grupo do Clubinho pode votar.', { show_alert: true });
    const { counted, isReady, vote } = await runtime.voteForBan(id, toUser(ctx.from!));
    await ctx.answerCbQuery(counted ? '✅ Voto registrado.' : 'ℹ️ Você já votou nesta votação.').catch(() => undefined);
    if (isReady) await tryBan(ctx.telegram, runtime, vote);
    else if (counted && vote.topicChatId && vote.topicMessageId) {
      await ctx.telegram.editMessageReplyMarkup(vote.topicChatId, vote.topicMessageId, undefined, topicKeyboard(vote)).catch(() => undefined);
    }
  });

  registerAction(bot, runtime, /^vb_veto_([0-9a-f]{12})_(-?\d+)$/, { command: 'ban', chatId: (match) => Number(match[2]) }, async (ctx, [, id]) => {
    const closed = await runtime.closeBanVote(id, { status: 'vetoed', moderatorId: ctx.from!.id });
    await conclude(ctx.telegram, runtime, closed);
  });
}

/** Vence as votações e retoma o que um reinício deixou pela metade. */
export async function settleBanVotes(telegram: Telegram, runtime: BotRuntime): Promise<void> {
  for (const { step, vote } of await runtime.dueBanVotes()) {
    try {
      if (step === 'abort') await abort(telegram, runtime, vote, 'A abertura foi interrompida.');
      else if (step === 'expire') await finish(telegram, runtime, vote, { status: 'expired' });
      else if (step === 'disable') await finish(telegram, runtime, vote, { status: 'cancelled', reason: 'A votação foi desligada neste grupo.' });
      else if (step === 'restore') await unmute(telegram, runtime, vote);
      else if (vote.status === 'open') await tryBan(telegram, runtime, vote);
      // O banimento pode ter saído antes da queda: só repete se a pessoa ainda não estiver banida.
      else if (await memberStatus(telegram, vote.chatId, vote.target.telegramId!) === 'kicked') await finish(telegram, runtime, vote, { status: 'approved' });
      else await applyBan(telegram, runtime, vote);
    } catch (error) {
      console.error(`[Votação] Falha em ${step} de ${vote.id}:`, describeError(error), describe(error));
    }
  }
}
