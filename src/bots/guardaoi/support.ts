import { Context, Telegraf, Telegram, TelegramError } from 'telegraf';
import { commonValues, respond } from '../../core/telegram/customCommands';
import { BotRuntime } from '../../core/api/runtime';
import { Channel, TelegramUser, Ticket } from '../../core/api/types';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { esc, formatDateTime, fullName, mentionPerson, mentionUser, staffName } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { announceHtml, button, editHtml, IncomingMessage, isPrivateChat, keyboard, privateLink, repliedMessage, replyHtml, sendExtra, sendPrivate, threadOf, toUser, withRetry } from '../../core/telegram/message';
import { release } from './permissions';

const TYPES: Record<string, string> = {
  denuncia: '📢 Denúncia', reclamacao: '😡 Reclamação', elogio: '😊 Elogio', sugestao: '💡 Sugestão',
  duvida: '❓ Dúvida', adms: '👤 Falar com adm',
};
/** Aberto pelo bot quando uma divulgação no canal é recusada; não aparece no menu. */
const LABELS: Record<string, string> = { ...TYPES, divulgacao: '📰 Divulgação' };
const LINK_HOURS = 24;

const tag = (ticket: Pick<Ticket, 'id'>): string => `#${ticket.id.toUpperCase()}`;
const label = (ticket: Ticket): string => LABELS[ticket.type] ?? esc(ticket.typeName);
const ticketIdIn = (text: string): string | undefined => /\b([a-f0-9]{8})\b/i.exec(text)?.[1]?.toLowerCase();

const menu = () => {
  const buttons = Object.entries(TYPES).map(([type, text]) => button(text, `atendimento_${type}`));
  return keyboard([buttons.slice(0, 2), buttons.slice(2, 4), buttons.slice(4, 6), buttons.slice(6)]);
};

/** O grupo da equipe é aquele em que algum tipo de atendimento foi configurado. */
export async function isSupportChat(runtime: BotRuntime, chatId: number): Promise<boolean> {
  return (await runtime.channels()).some((channel) => channel.purpose.startsWith('ticket:') && channel.chatId === chatId);
}

/** O link já não abre nada: venceu, foi revogado por alguém ou o grupo não o conhece mais. */
const DEAD_LINK = /invite_hash_(expired|invalid)|invite link (not found|is invalid|expired)|link_not_modified|chat_link_not_modified/i;

/** Revoga cada link no Telegram e devolve os que não valem mais. O que falhar continua guardado para uma nova tentativa. */
export async function revokeLinks(telegram: Telegram, invites: { chatId: number; link: string }[]): Promise<{ revoked: string[]; error: string | null }> {
  const revoked: string[] = [];
  let failure: string | null = null;
  for (const { chatId, link } of invites) {
    try {
      await withRetry(() => telegram.revokeChatInviteLink(chatId, link));
      revoked.push(link);
    } catch (error) {
      if (error instanceof TelegramError && DEAD_LINK.test(error.description)) revoked.push(link);
      else failure ??= error instanceof Error ? error.message : String(error);
    }
  }
  if (failure) console.warn('[Atendimento] Nem todos os links foram revogados:', failure);
  return { revoked, error: failure };
}

/** Todos os links do atendimento, não só o último: a equipe pode ter criado vários. */
async function revokeTicketLinks(telegram: Telegram, runtime: BotRuntime, ticket: Ticket, chatId: number): Promise<void> {
  const links = new Set([...(ticket.activeLinks ?? []), ...(ticket.inviteLink ? [ticket.inviteLink] : [])]);
  if (!links.size) return;
  const { revoked } = await revokeLinks(telegram, [...links].map((link) => ({ chatId, link })));
  if (revoked.length) await runtime.invitesRevoked(revoked).catch((error) => console.warn(`[Atendimento] Links de ${ticket.id} revogados, mas não marcados:`, error instanceof Error ? error.message : error));
}

/** Cria um convite de uso único para o grupo da equipe e o envia à pessoa. O anterior deixa de valer. */
async function inviteUser(ctx: Context, runtime: BotRuntime, ticket: Ticket): Promise<string> {
  await revokeTicketLinks(ctx.telegram, runtime, ticket, ticket.serviceChatId!);
  const invite = await ctx.telegram.createChatInviteLink(ticket.serviceChatId!, {
    name: `Atendimento ${tag(ticket)}`, member_limit: 1, expire_date: Math.floor(Date.now() / 1000) + LINK_HOURS * 3600 });
  await runtime.updateTicket(ticket.id, { status: 'in_progress', attendantId: ctx.from!.id, inviteLink: invite.invite_link });
  const sent = await sendPrivate(ctx.telegram, ticket.user.telegramId!,
    `🔗 <b>Link de Atendimento Direto</b>\n\nO administrador <b>${esc(fullName(toUser(ctx.from!)))}</b> criou um link para você entrar no grupo de atendimento:\n\n${invite.invite_link}\n\n`
    + `⚠️ <i>Este link permite apenas 1 entrada e vale por ${LINK_HOURS} horas.</i>\n\n💬 Se preferir, escreva aqui mesmo: suas mensagens chegam à equipe.`);
  return sent ? '✅ Link criado e enviado para o usuário!' : '⚠️ O link foi criado, mas a pessoa bloqueou o bot.';
}

/** Destino do tipo pedido; sem ele, o grupo geral da equipe ou qualquer outro destino de atendimento. */
export async function supportDestinations(runtime: BotRuntime, type: string): Promise<Channel[]> {
  const channels = (await runtime.channels()).filter((channel) => channel.purpose.startsWith('ticket:'));
  const rank = ({ purpose }: Channel) => purpose === `ticket:${type}` ? 0 : purpose === 'ticket:adms' ? 1 : 2;
  return channels.sort((a, b) => rank(a) - rank(b));
}

/** Publica o ticket no grupo da equipe. Nulo quando nenhum destino aceitou: o ticket continua aberto e é respondido pelo painel. */
export async function announceTicket(telegram: Telegram, runtime: BotRuntime, ticket: Ticket, user: TelegramUser, extraHtml?: string): Promise<Ticket | null> {
  const text = `🆕 <b>Novo Ticket de Atendimento</b>\n\n🆔 Ticket: ${tag(ticket)}\n👤 Usuário: ${mentionUser(user)}${user.username ? ` (@${user.username})` : ''}\n🆔 UserID: ${runtime.userTag(user.id)}\n📋 Tipo: ${label(ticket)}\n📅 Data: ${formatDateTime(new Date())}${extraHtml ? `\n\n${extraHtml}` : ''}`;
  for (const { chatId, threadId, purpose } of await supportDestinations(runtime, ticket.type)) {
    const notice = await withRetry(() => telegram.sendMessage(chatId, text,
      sendExtra({ threadId: threadId ?? undefined, markup: ticketButtons(ticket.id, '🔗 Criar Link de Atendimento') }))).catch((error) => {
      console.warn(`[Atendimento] ${purpose} recusou o ticket ${ticket.id}:`, error instanceof Error ? error.message : error);
      return null;
    });
    if (notice) return runtime.updateTicket(ticket.id, { serviceChatId: chatId, serviceThreadId: threadId, serviceMessageId: notice.message_id });
  }
  return null;
}

/** Sem grupo da equipe, o log é o aviso de que há alguém esperando. */
const warnUnreachable = (telegram: Telegram, runtime: BotRuntime, ticket: Ticket, user: TelegramUser, text?: string) => sendLog(telegram, runtime, 'erro',
  `🎫 <b>Atendimento sem grupo da equipe</b>\n\n<b>🆔 Ticket:</b> ${tag(ticket)}\n<b>👤 Pessoa:</b> ${mentionUser(user)}\n<b>📋 Tipo:</b> ${label(ticket)}${text ? `\n<b>💬 Mensagem:</b> ${esc(text.slice(0, 1000))}` : ''}\n\nResponda pelo painel, em Atendimento. Para receber aqui, configure o destino dos tickets e confira se o bot está no grupo.`,
  undefined, { outcome: 'failed', targetId: user.id });

async function close(ctx: Context, runtime: BotRuntime, ticket: Ticket): Promise<void> {
  await runtime.updateTicket(ticket.id, { status: 'closed' });
  await closeTicketFromPanel(ctx.telegram, runtime, ticket);
}

/** Encerra os reflexos no Telegram quando um ticket é fechado pelo painel ou pelo bot. */
export async function closeTicketFromPanel(telegram: Telegram, runtime: BotRuntime, ticket: Ticket): Promise<void> {
  const { telegramId } = ticket.user;
  if (ticket.serviceChatId) await revokeTicketLinks(telegram, runtime, ticket, ticket.serviceChatId);
  if (!telegramId) return;
  if (ticket.serviceChatId && !await runtime.role(telegramId)) {
    await telegram.banChatMember(ticket.serviceChatId, telegramId)
      .then(() => telegram.unbanChatMember(ticket.serviceChatId!, telegramId)).catch(() => undefined);
  }
  await sendPrivate(telegram, telegramId, `🔒 <b>Atendimento encerrado</b>\n\nO ticket <b>${tag(ticket)}</b> foi encerrado pela equipe. Se precisar, use /atendimento novamente.`);
}

/** Entrega no Telegram uma resposta enviada pela equipe pelo painel. */
export async function replyTicketFromPanel(telegram: Telegram, ticket: Ticket, text: string, author: string): Promise<void> {
  const { telegramId } = ticket.user;
  if (telegramId) {
    await sendPrivate(telegram, telegramId, `💬 <b>Resposta da equipe</b> (${tag(ticket)} · ${esc(author)})\n\n${esc(text)}`);
  }
  if (ticket.serviceChatId) {
    await telegram.sendMessage(
      ticket.serviceChatId,
      `💬 <b>${esc(author)}</b> respondeu ${tag(ticket)} pelo painel:\n\n${esc(text)}`,
      sendExtra({ threadId: ticket.serviceThreadId ?? undefined, replyTo: ticket.serviceMessageId ?? undefined }),
    ).catch(() => undefined);
  }
}

async function findTicket(runtime: BotRuntime, args: string, replied?: IncomingMessage): Promise<Ticket | null> {
  const ticketId = ticketIdIn(args);
  if (ticketId) return runtime.findTicket({ ticketId });
  return replied ? runtime.findTicket({ serviceMessageId: replied.message_id }) : null;
}

export function supportCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    atendimento: async (ctx) => {
      const open = await runtime.findTicket({ userId: ctx.from!.id });
      if (open) return respond(ctx, runtime, 'atendimento/open', { type: label(open), ticket: tag(open) });
      await respond(ctx, runtime, 'atendimento', {}, menu());
    },
    link: async (ctx, { args, message }) => {
      const ticket = await findTicket(runtime, args, repliedMessage(message));
      if (!ticket?.serviceChatId || !ticket.user.telegramId) return replyHtml(ctx, '❌ Responda a uma mensagem do ticket ou informe o ID: <code>/link #A1B2C3D4</code>');
      // A equipe toda precisa saber que o ticket já foi atendido ou encerrado.
      await announceHtml(ctx, `${await inviteUser(ctx, runtime, ticket)}\n\n🆔 Ticket: ${tag(ticket)}`);
    },
    fecharticket: async (ctx, { args, message }) => {
      const ticket = await findTicket(runtime, args, repliedMessage(message));
      if (!ticket) return replyHtml(ctx, '❌ Nenhum ticket aberto encontrado. Use: <code>/fecharticket #A1B2C3D4</code>');
      await close(ctx, runtime, ticket);
      await announceHtml(ctx, `✅ Ticket ${tag(ticket)} fechado com sucesso!`);
    },
  };
}

const ticketButtons = (id: string, linkText: string) => keyboard([[button(linkText, `create_link_${id}`)], [button('🔒 Encerrar Ticket', `close_ticket_${id}`)]]);

export function registerSupportButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, new RegExp(`^atendimento_(${Object.keys(TYPES).join('|')})$`), 'community', async (ctx, [, type]) => {
    const user = toUser(ctx.from!);
    const { created, ticket } = await runtime.openTicket(user, type);
    if (!created) return ctx.answerCbQuery('⚠️ Você já possui um ticket em aberto!', { show_alert: true });
    if (!await announceTicket(ctx.telegram, runtime, ticket, user)) await warnUnreachable(ctx.telegram, runtime, ticket, user);
    const reply = await runtime.response('atendimento', { variant: isPrivateChat(ctx) ? 'created' : 'created_group', values: { ...commonValues(ctx), type: label(ticket), ticket: tag(ticket) } });
    const open = isPrivateChat(ctx) ? [] : [[{ text: '💬 Abrir privado', url: privateLink(ctx) }]];
    await editHtml(ctx, reply.text || '✅', { inline_keyboard: [...open, ...reply.buttons] });
  });

  registerAction(bot, runtime, /^(create_link|close_ticket)_([a-f0-9]{8})$/i, 'admin', async (ctx, [, action, id]) => {
    const ticket = await runtime.findTicket({ ticketId: id.toLowerCase() });
    if (!ticket) return ctx.answerCbQuery('⚠️ Este ticket já está fechado.', { show_alert: true });
    const message = ctx.callbackQuery!.message;
    const original = esc(message && 'text' in message ? message.text.split('\n\n🔗 Link criado por')[0] : '');
    const by = staffName(toUser(ctx.from!));
    if (action === 'create_link') {
      if (!ticket.user.telegramId) return ctx.answerCbQuery('⚠️ Esta pessoa não tem Telegram vinculado.', { show_alert: true });
      const result = await inviteUser(ctx, runtime, ticket);
      await editHtml(ctx, `${original}\n\n🔗 Link criado por ${by}`, ticketButtons(ticket.id, '🔗 Novo link'));
      return ctx.answerCbQuery(result, { show_alert: result.startsWith('⚠️') });
    }
    await close(ctx, runtime, ticket);
    await editHtml(ctx, `${original}\n\n🔒 Encerrado por ${by}`, keyboard([[button('✅ Ticket Encerrado', 'ticket_closed')]]));
  });
  bot.action('ticket_closed', (ctx) => ctx.answerCbQuery('ℹ️ Este ticket já foi encerrado.'));
}

/** Mensagem privada que não é comando vai para o tópico da equipe. */
export async function relayFromUser(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<void> {
  const found = await runtime.findTicket({ userId: message.from!.id });
  if (!found) {
    await replyHtml(ctx, '❌ Você não possui atendimento ativo. Use /atendimento para abrir um novo ticket.');
    return;
  }
  const user = toUser(message.from!);
  const text = message.text ?? message.caption ?? '[Mídia]';
  // O grupo da equipe pode ter sido configurado depois da abertura.
  const ticket = found.serviceChatId ? found : await announceTicket(ctx.telegram, runtime, found, user) ?? found;
  const serviceMessageId = ticket.serviceChatId ? await forwardToStaff(ctx.telegram, ticket, message).catch((error) => {
    console.warn(`[Atendimento] Mensagem do ticket ${ticket.id} não chegou ao grupo da equipe:`, error instanceof Error ? error.message : error);
    return undefined;
  }) : undefined;
  // A mensagem fica guardada de qualquer forma: a equipe também lê e responde pelo painel.
  await runtime.addTicketMessage(ticket.id, { authorId: user.id, fromStaff: false, text, serviceMessageId });
  if (!serviceMessageId) await warnUnreachable(ctx.telegram, runtime, ticket, user, text);
  await replyHtml(ctx, '✅ Mensagem enviada para o atendimento.');
}

async function forwardToStaff(telegram: Telegram, ticket: Ticket, message: IncomingMessage): Promise<number> {
  const chatId = ticket.serviceChatId!;
  const options = { replyTo: ticket.serviceMessageId ?? undefined, threadId: ticket.serviceThreadId ?? undefined };
  const header = `💬 <b>Resposta do Usuário</b> - Ticket ${tag(ticket)}\n👤 ${mentionPerson(ticket.user)}`;
  const body = message.text ? `\n\n${esc(message.text.slice(0, 3500))}` : '';
  const notice = await withRetry(() => telegram.sendMessage(chatId, header + body, sendExtra(options)));
  if (message.text) return notice.message_id;
  const copy = await withRetry(() => telegram.copyMessage(chatId, message.chat.id, message.message_id, {
    reply_parameters: { message_id: notice.message_id, allow_sending_without_reply: true }, message_thread_id: options.threadId }));
  return copy.message_id;
}

/** Resposta da equipe a uma mensagem do ticket volta para a pessoa. */
export async function relayFromStaff(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<void> {
  const replied = repliedMessage(message);
  if (!replied || replied.from?.id !== ctx.botInfo.id || message.text?.startsWith('/') || !await runtime.role(message.from!.id)) return;
  const ticket = await runtime.findTicket({ serviceMessageId: replied.message_id });
  if (!ticket?.user.telegramId) return;
  const userId = ticket.user.telegramId;
  const header = `💬 <b>Resposta do Atendimento</b> - Ticket ${tag(ticket)}\n👤 Respondido por: ${esc(fullName(toUser(message.from!)))}`;
  const body = message.text ? `\n\n${esc(message.text.slice(0, 3500))}` : '';
  const sent = await sendPrivate(ctx.telegram, userId, header + body)
    && (Boolean(message.text) || await ctx.telegram.copyMessage(userId, message.chat.id, message.message_id).then(() => true, () => false));
  if (sent) {
    if (ticket.status === 'open') await runtime.updateTicket(ticket.id, { status: 'in_progress', attendantId: message.from!.id });
    await runtime.addTicketMessage(ticket.id, { authorId: message.from!.id, fromStaff: true, text: message.text ?? message.caption ?? '[Mídia]', serviceMessageId: message.message_id });
  }
  await replyHtml(ctx, sent ? '✅ Resposta enviada ao usuário!' : '❌ Não foi possível enviar. Talvez a pessoa tenha bloqueado o bot.');
}

/** Só a equipe e quem tem ticket entram no grupo de atendimento. */
export async function admitToSupport(telegram: Telegram, runtime: BotRuntime, chatId: number, user: TelegramUser): Promise<void> {
  if (await runtime.role(user.id)) return;
  const ticket = await runtime.findTicket({ userId: user.id });
  if (ticket?.status !== 'in_progress') {
    await telegram.banChatMember(chatId, user.id);
    await telegram.unbanChatMember(chatId, user.id);
    await sendPrivate(telegram, user.id, '⚠️ O grupo de atendimento é só para quem tem um ticket em andamento. Use /atendimento para abrir um.');
    return;
  }
  await revokeTicketLinks(telegram, runtime, ticket, chatId);
  await release(telegram, chatId, user.id).catch(() => undefined);
  const welcome = await telegram.sendMessage(chatId,
    `👋 <b>Bem-vindo(a), ${mentionUser(user)}!</b>\n\n🎫 Você foi adicionado ao grupo para atendimento do ticket <b>${tag(ticket)}</b>\n📋 <b>Tipo:</b> ${label(ticket)}\n\n💬 Um administrador vai falar com você neste tópico.`,
    sendExtra({ threadId: ticket.serviceThreadId ?? undefined, replyTo: ticket.serviceMessageId ?? undefined }));
  // O ID da boas-vindas é o "offset": o painel mostra, neste ticket, o que vier depois dela até a pessoa sair.
  await runtime.ticketJoined(ticket.id, chatId, welcome.message_id).catch((error) => {
    console.warn(`[Atendimento] A entrada no ticket ${ticket.id} não foi marcada:`, error instanceof Error ? error.message : error);
  });
}

const MEDIA = ['photo', 'video', 'document', 'audio', 'voice', 'sticker', 'animation', 'video_note'] as const;

/** Conversa no grupo da equipe: fica no histórico do ticket de quem está lá dentro. */
export async function recordSupportMessage(runtime: BotRuntime, message: IncomingMessage): Promise<void> {
  if (!message.from || message.from.is_bot) return;
  const mediaType = MEDIA.find((type) => type in message) ?? null;
  const text = message.text ?? message.caption ?? null;
  if (!text && !mediaType) return;
  await runtime.supportChatMessage({
    chatId: message.chat.id, messageId: message.message_id, threadId: threadOf(message) ?? null, author: toUser(message.from), text, mediaType, date: message.date,
  }).catch((error) => console.warn('[Atendimento] Mensagem do grupo da equipe não foi gravada:', error instanceof Error ? error.message : error));
}

/** Saiu do grupo da equipe: a conversa do ticket termina aqui. */
export async function leftSupport(runtime: BotRuntime, chatId: number, userId: number): Promise<void> {
  if (await runtime.role(userId)) return;
  await runtime.supportChatLeft(chatId, userId).catch(() => undefined);
}
