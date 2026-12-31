import { Context, Telegraf, Telegram } from 'telegraf';
import type { InlineKeyboardMarkup, MessageEntity } from 'telegraf/types';
import { BotRuntime } from '../../core/api/runtime';
import { Channel, ClubRights, Community, Promotion, ReserveResult } from '../../core/api/types';
import { once } from '../../core/cache';
import { CommandHandler, registerAction, replyWithError } from '../../core/telegram/commands';
import { esc, formatDate, mentionPerson, mentionUser, messageLink, staffName, userTag } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, editHtml, IncomingMessage, isPermanent, keyboard, replyHtml, sendExtra, sendPrivate, toUser, withRetry } from '../../core/telegram/message';
import { relayFromUser } from './support';

/** Reservadas: nunca respondem como extra. */
export const PROMOTION_TAGS = ['div', 'divulgacao', 'pub'];
const NOTICE_SECONDS = 60;
const REASONS = ['Conteúdo fora das regras', 'Fora do tema do canal', 'Imagem ou texto com problema', 'Já divulgado há pouco tempo'];

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 300);
const plainTag = (tag: string): string => tag.replace(/^#/, '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Uma das hashtags inteiras na legenda, como o Telegram as reconhece: `#divertido` não conta. */
export function hasPromotionTag({ caption, caption_entities: entities }: Pick<IncomingMessage, 'caption' | 'caption_entities'>): boolean {
  return (entities ?? []).some((entity) => entity.type === 'hashtag'
    && PROMOTION_TAGS.includes(plainTag((caption ?? '').slice(entity.offset, entity.offset + entity.length).split('@')[0])));
}

/** Por que não pode, dito para a pessoa. */
export function refusalText({ outcome, rights }: Pick<ReserveResult, 'outcome' | 'rights'>, kind: 'group' | 'channel'): string {
  const place = kind === 'group' ? 'nos grupos' : 'no canal de notícias';
  switch (outcome) {
    case 'not_subscriber': return '⭐ As divulgações são exclusivas de quem tem assinatura ativa do Clubinho.';
    case 'benefit_off': return '🚫 As suas divulgações foram suspensas pela equipe. Use /atendimento no privado para falar com ela.';
    case 'not_in_plan': return `📦 O seu plano (${esc(rights?.planName)}) não inclui divulgação ${place}.`;
    case 'no_balance': return `📭 Você já usou as suas ${rights![kind].limit} divulgações ${place} neste ciclo. O saldo volta em ${formatDate(rights!.renewsAt)}.`;
    default: return '⚠️ Este grupo não aceita divulgações.';
  }
}

const balanceLine = (label: string, { limit, available, reserved }: ClubRights['group']): string =>
  limit ? `${label}: <b>${available} de ${limit}</b>${reserved ? ` (${reserved} em andamento)` : ''}` : `${label}: não incluído no plano`;

export function promotionCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    divulgar: async (ctx) => {
      const rights = await runtime.clubRights(ctx.from!.id);
      if (!rights) return replyHtml(ctx, '⭐ As divulgações são exclusivas de quem tem assinatura ativa do Clubinho.');
      if (!rights.benefits.divulgacao) return replyHtml(ctx, refusalText({ outcome: 'benefit_off', rights }, 'group'));
      await replyHtml(ctx, `📣 <b>Suas divulgações</b>\n\n📦 <b>Plano:</b> ${esc(rights.planName)}\n${balanceLine('👥 Nos grupos', rights.group)}\n${balanceLine('📰 No canal de notícias', rights.channel)}\n`
        + `🔄 <b>O saldo volta em:</b> ${formatDate(rights.renewsAt)}\n\n📌 <b>Como divulgar</b>\nEnvie uma <b>foto com legenda</b> e <code>#div</code>, <code>#divulgacao</code> ou <code>#pub</code>.\n• No grupo: a mensagem é fixada. O saldo vale para todos os grupos.`
        + (rights.channel.limit ? '\n• Aqui no privado: vai para a equipe aprovar e sai no canal de notícias.' : ''));
    },
  };
}

// ---- Nos grupos ----

async function notice(ctx: Context, runtime: BotRuntime, text: string): Promise<void> {
  const sent = await replyHtml(ctx, text);
  await runtime.scheduleDeletion(sent.chat.id, sent.message_id, NOTICE_SECONDS, 'notice', ctx.from?.id);
}

/**
 * A resposta da divulgação vai para o privado de quem divulgou, para não poluir o grupo.
 * Só quando o Telegram não deixa (a pessoa nunca iniciou o bot) ela aparece no grupo, e some depois de um minuto.
 */
async function tellMember(ctx: Context, runtime: BotRuntime, group: Community, messageId: number, text: string): Promise<void> {
  const where = `\n\n💬 <b>Grupo:</b> <a href="${messageLink(group.chatId, messageId)}">${esc(group.name)}</a>`;
  if (await sendPrivate(ctx.telegram, ctx.from!.id, text + where)) return;
  await notice(ctx, runtime, `${text}\n\n<i>Inicie uma conversa comigo no privado para receber estes avisos lá.</i>`);
}

/** Fixa e só então gasta a unidade. Verdadeiro quando a mensagem ficou fixada. */
async function pin(telegram: Telegram, runtime: BotRuntime, promotionId: string, chatId: number, messageId: number): Promise<{ pinned: boolean; failed: boolean }> {
  try {
    await withRetry(() => telegram.pinChatMessage(chatId, messageId, { disable_notification: true }));
  } catch (error) {
    const failed = isPermanent(error);
    await runtime.finishPromotion(promotionId, { result: failed ? 'failed' : 'uncertain', reason: describe(error) });
    return { pinned: false, failed };
  }
  await runtime.finishPromotion(promotionId, { result: 'consumed', chatId, messageId });
  return { pinned: true, failed: false };
}

const logPin = (telegram: Telegram, runtime: BotRuntime, person: string, userId: number, group: string, chatId: number, messageId: number, pinned: boolean, caption: string) =>
  sendLog(telegram, runtime, 'divulgacao',
    `#DIVULGACAO ${pinned ? '📌 <b>Divulgação fixada</b>' : '❌ <b>Divulgação não fixada</b>'}\n\n<b>👤 Membro:</b> ${person}\n<b>🆔 ID:</b> ${runtime.userTag(userId, chatId)}\n<b>💬 Grupo:</b> ${esc(group)}\n`
    + `${pinned ? '' : '<b>Motivo:</b> o bot não pode fixar mensagens aqui. O saldo não foi gasto.\n'}<b>📝 Legenda:</b> ${esc(caption.slice(0, 200))}\n<b>🔗 Link:</b> <a href="${messageLink(chatId, messageId)}">Ver mensagem</a>`,
    undefined, { outcome: pinned ? 'applied' : 'failed', chatId, actorId: userId });

/** Foto com legenda e hashtag, num grupo oficial. Uma mensagem usa uma unidade, mesmo com várias hashtags. */
export async function handleGroupPromotion(ctx: Context, runtime: BotRuntime, group: Community, message: IncomingMessage): Promise<void> {
  if (!hasPromotionTag(message)) return;
  if (!message.photo) return tellMember(ctx, runtime, group, message.message_id, '📸 Para divulgar, envie uma <b>foto com legenda</b>. Vídeos e arquivos não são aceitos.');
  const user = toUser(message.from!);
  const { message_id: messageId } = message;
  const reserved = await runtime.reserveGroupPromotion({ user, chatId: group.chatId, messageId, caption: message.caption!.slice(0, 1024) });
  if (reserved.outcome === 'duplicate') return;
  if (reserved.outcome !== 'reserved') return tellMember(ctx, runtime, group, messageId, refusalText(reserved, 'group'));
  const { pinned, failed } = await pin(ctx.telegram, runtime, reserved.promotionId!, group.chatId, messageId);
  if (pinned || failed) await logPin(ctx.telegram, runtime, mentionUser(user), user.id, group.name, group.chatId, messageId, pinned, message.caption!);
  const { available, limit } = reserved.rights!.group;
  await tellMember(ctx, runtime, group, messageId, pinned ? `📌 Divulgação fixada! Restam <b>${available} de ${limit}</b> neste ciclo.`
    : failed ? '❌ Não consegui fixar a mensagem, então o seu saldo não foi gasto. A equipe já foi avisada.'
      : '⏳ O Telegram não confirmou a fixação. Vou tentar de novo em instantes.');
}

// ---- No canal de notícias ----

const reviewKeyboard = (id: string): InlineKeyboardMarkup => keyboard([[button('✅ Aprovar', `pr_ok_${id}`), button('❌ Desaprovar', `pr_no_${id}`)]]);
const reasonKeyboard = (id: string): InlineKeyboardMarkup => keyboard([...REASONS.map((reason, index) => [button(reason, `pr_r${index}_${id}`)]), [button('⬅️ Voltar', `pr_back_${id}`)]]);
const checkKeyboard = (id: string): InlineKeyboardMarkup => keyboard([[button('✅ Saiu no canal', `pr_yes_${id}`)], [button('↩️ Não saiu: voltar à análise', `pr_not_${id}`)]]);

const requestText = (promotion: Promotion, status: string): string =>
  `📰 <b>Pedido de divulgação no canal</b>\n\n👤 <b>Membro:</b> ${mentionPerson(promotion.user)}${promotion.user.username ? ` (@${esc(promotion.user.username)})` : ''}\n🆔 ${userTag(promotion.user.telegramId)}\n📅 <b>Prazo:</b> ${promotion.expiresAt ? formatDate(promotion.expiresAt) : '-'}\n\n${status}`;

/** Grupo da equipe: o destino da divulgação ou, sem ele, o de qualquer atendimento. */
async function reviewChannel(runtime: BotRuntime): Promise<Channel | undefined> {
  return await runtime.channel('ticket:divulgacao', 'ticket:adms') ?? (await runtime.channels()).find((channel) => channel.purpose.startsWith('ticket:'));
}

const sendFrozen = (telegram: Telegram, channel: Channel, promotion: Pick<Promotion, 'fileId' | 'caption' | 'captionEntities'>) => withRetry(() => telegram.sendPhoto(
  channel.chatId, promotion.fileId!, {
    caption: promotion.caption ?? undefined, caption_entities: promotion.captionEntities, ...(channel.threadId ? { message_thread_id: channel.threadId } : {}) }));

/** Verdadeiro quando a mensagem do privado é uma divulgação e não deve seguir para o atendimento. */
export async function handlePrivatePromotion(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<boolean> {
  if (!message.photo || !hasPromotionTag(message)) return false;
  const [rights, ticket] = await Promise.all([runtime.clubRights(message.from!.id), runtime.findTicket({ userId: message.from!.id })]);
  if (!ticket) {
    await requestChannelPost(ctx, runtime, message);
    return true;
  }
  if (!rights?.benefits.divulgacao || !rights.channel.limit) return false;
  // Com um atendimento aberto, a foto pode ser parte da conversa.
  await ctx.telegram.sendMessage(ctx.chat!.id, '🤔 Você tem um atendimento aberto. O que faço com esta foto?', sendExtra({
    replyTo: message.message_id, markup: keyboard([[button('📰 Pedir divulgação no canal', 'pr_ask')], [button('💬 Enviar ao atendimento', 'pr_relay')]]) }));
  return true;
}

async function requestChannelPost(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<void> {
  const reply = (text: string) => ctx.telegram.sendMessage(message.chat.id, text, sendExtra({ replyTo: message.message_id }));
  const [review, news] = await Promise.all([reviewChannel(runtime), runtime.channel('noticias')]);
  const user = toUser(message.from!);
  if (!review || !news) {
    await sendLog(ctx.telegram, runtime, 'erro',
      `⚠️ <b>Divulgação no canal sem destino</b>\n\n${mentionUser(user)} tentou divulgar, mas falta configurar ${!review ? 'o grupo de atendimento' : 'o canal de notícias'} no painel, em Configurações do bot.`,
      undefined, { outcome: 'failed', actorId: user.id });
    await reply('⚠️ A divulgação no canal ainda não está configurada. Fale com um administrador.');
    return;
  }
  const reserved = await runtime.reserveChannelPromotion({
    user, chatId: message.chat.id, messageId: message.message_id, fileId: message.photo!.at(-1)!.file_id, caption: message.caption!.slice(0, 1024),
    captionEntities: (message.caption_entities ?? []) as MessageEntity[] });
  if (reserved.outcome === 'duplicate') {
    await reply('ℹ️ Este pedido já foi recebido.');
    return;
  }
  if (reserved.outcome !== 'reserved') {
    await reply(`${refusalText(reserved, 'channel')}${reserved.rights?.group.limit ? '\n\nNos grupos, use a mesma foto com <code>#div</code>.' : ''}`);
    return;
  }
  const id = reserved.promotionId!;
  try {
    const photo = await sendFrozen(ctx.telegram, review, { fileId: message.photo!.at(-1)!.file_id, caption: message.caption ?? null, captionEntities: (message.caption_entities ?? []) as MessageEntity[] });
    const card = await ctx.telegram.sendMessage(review.chatId,
      `📰 <b>Pedido de divulgação no canal</b>\n\n👤 <b>Membro:</b> ${mentionUser(user)}${user.username ? ` (@${esc(user.username)})` : ''}\n🆔 ${userTag(user.id)}\n📦 <b>Plano:</b> ${esc(reserved.rights!.planName)}\n\n⏳ Aguardando um administrador.`,
      sendExtra({ replyTo: photo.message_id, threadId: review.threadId ?? undefined, markup: reviewKeyboard(id) }));
    await runtime.reviewPromotion(id, { chatId: review.chatId, threadId: review.threadId, messageId: card.message_id });
  } catch (error) {
    await runtime.finishPromotion(id, { result: 'failed', reason: describe(error) });
    console.error('[Divulgação] O pedido não chegou à equipe:', describe(error));
    await reply('❌ Não consegui avisar a equipe, então o seu saldo não foi gasto. Tente de novo em instantes.');
    return;
  }
  await reply('✅ <b>Pedido enviado!</b>\n\nA equipe vai analisar a sua divulgação e eu aviso aqui. O que vale é a foto e a legenda como estão agora.');
}

async function publish(ctx: Context, runtime: BotRuntime, id: string): Promise<unknown> {
  const news = await runtime.channel('noticias');
  if (!news) return ctx.answerCbQuery('⚠️ O canal de notícias não está configurado no painel.', { show_alert: true });
  const { eligible, promotion } = await runtime.approvePromotion(id, ctx.from!.id);
  const by = staffName(toUser(ctx.from!));
  if (!eligible) {
    await editHtml(ctx, requestText(promotion, '🚫 Não publicado: a pessoa não tem mais direito a esta divulgação.'));
    return sendPrivate(ctx.telegram, promotion.user.telegramId!, '🚫 A sua divulgação não foi publicada porque a assinatura ou o plano mudou durante a análise.');
  }
  let published;
  try {
    published = await sendFrozen(ctx.telegram, news, promotion);
  } catch (error) {
    const failed = isPermanent(error);
    const saved = await runtime.finishPromotion(id, { result: failed ? 'failed' : 'uncertain', reason: describe(error) });
    return editHtml(ctx, failed
      ? requestText(saved, `❌ O canal recusou a publicação: ${esc(describe(error))}\nConfira se o bot pode postar lá e aprove de novo.`)
      : requestText(saved, '⚠️ O Telegram não confirmou a publicação. Confira o canal antes de continuar.'), failed ? reviewKeyboard(id) : checkKeyboard(id));
  }
  const saved = await runtime.finishPromotion(id, { result: 'consumed', chatId: news.chatId, messageId: published.message_id });
  await announcePublished(ctx, runtime, saved, by);
}

async function announcePublished(ctx: Context, runtime: BotRuntime, promotion: Promotion, by: string): Promise<void> {
  const link = promotion.publishedChatId && promotion.publishedMessageId ? messageLink(promotion.publishedChatId, promotion.publishedMessageId) : null;
  await editHtml(ctx, requestText(promotion, `✅ Aprovado por ${by}.${link ? ` <a href="${link}">Ver no canal</a>` : ''}`));
  await sendPrivate(ctx.telegram, promotion.user.telegramId!, `✅ <b>A sua divulgação foi publicada no canal de notícias!</b>${link ? `\n\n🔗 <a href="${link}">Ver publicação</a>` : ''}`);
  await sendLog(ctx.telegram, runtime, 'divulgacao', `#DIVULGACAO 📰 <b>Publicada no canal</b>\n\n<b>👤 Membro:</b> ${mentionPerson(promotion.user)}\n<b>👮 Aprovada por:</b> ${by}`,
    undefined, { outcome: 'applied', actorId: ctx.from!.id, targetId: promotion.user.telegramId, reference: promotion.id });
}

export function registerPromotionButtons(bot: Telegraf, runtime: BotRuntime): void {
  bot.action(/^pr_(ask|relay)$/, async (ctx) => {
    try {
      const card = ctx.callbackQuery.message;
      const original = card && 'reply_to_message' in card ? card.reply_to_message as IncomingMessage | undefined : undefined;
      await ctx.answerCbQuery().catch(() => undefined);
      if (!original?.photo || !original.caption) return void await editHtml(ctx, '⚠️ Não encontrei mais a foto. Envie de novo, por favor.');
      await editHtml(ctx, ctx.match[1] === 'ask' ? '📰 Pedido de divulgação.' : '💬 Foto enviada ao atendimento.');
      await (ctx.match[1] === 'ask' ? requestChannelPost(ctx, runtime, original) : relayFromUser(ctx, runtime, original));
    } catch (error) {
      await replyWithError(ctx, error);
    }
  });

  registerAction(bot, runtime, /^pr_ok_([0-9a-f-]{36})$/, 'admin', (ctx, [, id]) => publish(ctx, runtime, id));
  registerAction(bot, runtime, /^pr_(no|back)_([0-9a-f-]{36})$/, 'admin', (ctx, [, step, id]) =>
    ctx.editMessageReplyMarkup(step === 'no' ? reasonKeyboard(id) : reviewKeyboard(id)));
  registerAction(bot, runtime, /^pr_r(\d)_([0-9a-f-]{36})$/, 'admin', async (ctx, [, index, id]) => {
    const reason = REASONS[Number(index)];
    if (!reason) return;
    const { promotion, ticketId } = await runtime.rejectPromotion(id, ctx.from!.id, reason);
    await editHtml(ctx, requestText(promotion, `❌ Desaprovado por ${staffName(toUser(ctx.from!))}: ${esc(reason)}\n\n🎫 Atendimento #${ticketId.toUpperCase()}. Responda a esta mensagem para falar com a pessoa.`),
      keyboard([[button('🔒 Encerrar Ticket', `close_ticket_${ticketId}`)]]));
    await sendPrivate(ctx.telegram, promotion.user.telegramId!,
      `❌ <b>A sua divulgação no canal não foi aprovada.</b>\n\n<b>Motivo:</b> ${esc(reason)}\n\nO seu saldo foi devolvido. Abri o atendimento <b>#${ticketId.toUpperCase()}</b>: escreva aqui para falar com a equipe.`);
    await sendLog(ctx.telegram, runtime, 'divulgacao', `#DIVULGACAO ❌ <b>Recusada no canal</b>\n\n<b>👤 Membro:</b> ${mentionPerson(promotion.user)}\n<b>👮 Por:</b> ${staffName(toUser(ctx.from!))}\n<b>Motivo:</b> ${esc(reason)}`,
      undefined, { outcome: 'reverted', actorId: ctx.from!.id, targetId: promotion.user.telegramId, reference: id });
  });
  registerAction(bot, runtime, /^pr_(yes|not)_([0-9a-f-]{36})$/, 'admin', async (ctx, [, answer, id]) => {
    const promotion = await runtime.finishPromotion(id, { result: answer === 'yes' ? 'consumed' : 'failed', checkedBy: ctx.from!.id, reason: answer === 'yes' ? null : 'Conferido: não saiu no canal.' });
    if (answer === 'yes') return announcePublished(ctx, runtime, promotion, staffName(toUser(ctx.from!)));
    await editHtml(ctx, requestText(promotion, '⏳ Aguardando um administrador.'), reviewKeyboard(id));
  });
}

/** Retoma o que ficou no meio: fixa de novo (não duplica), pede conferência do canal e avisa quem ficou sem resposta. */
export async function settlePromotions(telegram: Telegram, runtime: BotRuntime): Promise<void> {
  const { pins, uncertain, expired } = await runtime.duePromotions();
  for (const promotion of pins) {
    const { pinned, failed } = await pin(telegram, runtime, promotion.id, promotion.chatId, promotion.messageId);
    if (pinned && promotion.user.telegramId) {
      // A pessoa ouviu "vou tentar de novo": avisa que deu certo.
      await sendPrivate(telegram, promotion.user.telegramId, `📌 Divulgação fixada${promotion.groupName ? ` em <b>${esc(promotion.groupName)}</b>` : ''}! <a href="${messageLink(promotion.chatId, promotion.messageId)}">Ver mensagem</a>`);
    }
    if (pinned || failed) {
      await logPin(telegram, runtime, mentionPerson(promotion.user), promotion.user.telegramId!, promotion.groupName ?? '', promotion.chatId, promotion.messageId, pinned, promotion.caption ?? '');
    }
  }
  const editCard = (promotion: Promotion, status: string, markup?: InlineKeyboardMarkup) => promotion.reviewChatId && promotion.reviewMessageId
    ? telegram.editMessageText(promotion.reviewChatId, promotion.reviewMessageId, undefined, requestText(promotion, status), sendExtra({ markup })).catch(() => undefined) : undefined;
  for (const promotion of uncertain) await editCard(promotion, '⚠️ A publicação foi interrompida. Confira o canal antes de continuar.', checkKeyboard(promotion.id));
  for (const promotion of expired) {
    await editCard(promotion, '⌛ O prazo de análise terminou. O saldo voltou para a pessoa.');
    if (await once(`promotion-expired:${promotion.id}`, 86_400)) {
      await sendPrivate(telegram, promotion.user.telegramId!, '⌛ O seu pedido de divulgação no canal não foi analisado a tempo. O saldo foi devolvido e você pode enviar de novo.');
    }
  }
}
