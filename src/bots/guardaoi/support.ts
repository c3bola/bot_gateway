import { Context, Telegraf, Telegram } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Community, TelegramUser, Ticket } from '../../core/api/types';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { esc, formatDateTime, fullName, mentionPerson, mentionUser } from '../../core/telegram/html';
import { button, editHtml, IncomingMessage, keyboard, repliedMessage, replyHtml, requirePrivate, sendExtra, sendPrivate, threadOf, toChat, toUser } from '../../core/telegram/message';
import { logConfig } from './groups';
import { release } from './permissions';

const TYPES: Record<string, string> = {
  denuncia: '📢 Denúncia', reclamacao: '😡 Reclamação', elogio: '😊 Elogio', sugestao: '💡 Sugestão',
  parceria: '🎮 Streamer (Parceiro)', duvida: '❓ Dúvida', adms: '👤 Falar com adm',
};
const LINK_HOURS = 24;

const tag = (ticket: Pick<Ticket, 'id'>): string => `#${ticket.id.toUpperCase()}`;
const label = (ticket: Ticket): string => TYPES[ticket.type] ?? esc(ticket.typeName);
const ticketIdIn = (text: string): string | undefined => /\b([a-f0-9]{8})\b/i.exec(text)?.[1]?.toLowerCase();

const menu = () => {
  const buttons = Object.entries(TYPES).map(([type, text]) => button(text, `atendimento_${type}`));
  return keyboard([buttons.slice(0, 2), buttons.slice(2, 4), buttons.slice(4, 6), buttons.slice(6)]);
};

/** O grupo da equipe é aquele em que algum tipo de atendimento foi configurado. */
export async function isSupportChat(runtime: BotRuntime, chatId: number): Promise<boolean> {
  return (await runtime.channels()).some((channel) => channel.purpose.startsWith('ticket:') && channel.chatId === chatId);
}

/** Cria um convite de uso único para o grupo da equipe e o envia à pessoa. */
async function inviteUser(ctx: Context, runtime: BotRuntime, ticket: Ticket): Promise<string> {
  const invite = await ctx.telegram.createChatInviteLink(ticket.serviceChatId!, {
    name: `Atendimento ${tag(ticket)}`, member_limit: 1, expire_date: Math.floor(Date.now() / 1000) + LINK_HOURS * 3600 });
  await runtime.updateTicket(ticket.id, { status: 'in_progress', attendantId: ctx.from!.id, inviteLink: invite.invite_link });
  const sent = await sendPrivate(ctx.telegram, ticket.user.telegramId!,
    `🔗 <b>Link de Atendimento Direto</b>\n\nO administrador <b>${esc(fullName(toUser(ctx.from!)))}</b> criou um link para você entrar no grupo de atendimento:\n\n${invite.invite_link}\n\n`
    + `⚠️ <i>Este link permite apenas 1 entrada e vale por ${LINK_HOURS} horas.</i>\n\n💬 Se preferir, escreva aqui mesmo: suas mensagens chegam à equipe.`);
  return sent ? '✅ Link criado e enviado para o usuário!' : '⚠️ O link foi criado, mas a pessoa bloqueou o bot.';
}

async function close(ctx: Context, runtime: BotRuntime, ticket: Ticket): Promise<void> {
  await runtime.updateTicket(ticket.id, { status: 'closed' });
  const { telegramId } = ticket.user;
  if (!telegramId) return;
  if (ticket.serviceChatId && !await runtime.role(telegramId)) {
    // Remove do grupo da equipe sem deixar a pessoa banida.
    await ctx.telegram.banChatMember(ticket.serviceChatId, telegramId)
      .then(() => ctx.telegram.unbanChatMember(ticket.serviceChatId!, telegramId)).catch(() => undefined);
    if (ticket.inviteLink) await ctx.telegram.revokeChatInviteLink(ticket.serviceChatId, ticket.inviteLink).catch(() => undefined);
  }
  await sendPrivate(ctx.telegram, telegramId, `🔒 <b>Atendimento encerrado</b>\n\nO ticket <b>${tag(ticket)}</b> foi encerrado pela equipe. Se precisar, use /atendimento novamente.`);
}

async function findTicket(runtime: BotRuntime, args: string, replied?: IncomingMessage): Promise<Ticket | null> {
  const ticketId = ticketIdIn(args);
  if (ticketId) return runtime.findTicket({ ticketId });
  return replied ? runtime.findTicket({ serviceMessageId: replied.message_id }) : null;
}

export function supportCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    atendimento: async (ctx) => {
      if (!await requirePrivate(ctx)) return;
      const open = await runtime.findTicket({ userId: ctx.from!.id });
      if (open) return replyHtml(ctx, `⚠️ Você já possui um ticket em aberto.\n\n📋 Tipo: ${label(open)}\n🆔 Ticket: ${tag(open)}\n\nAguarde o atendimento dos administradores.`);
      await replyHtml(ctx, '🎫 <b>Sistema de Atendimento</b>\n\nSelecione uma das opções abaixo para abrir um ticket:', menu());
    },
    link: async (ctx, { args, message }) => {
      const ticket = await findTicket(runtime, args, repliedMessage(message));
      if (!ticket?.serviceChatId || !ticket.user.telegramId) return replyHtml(ctx, '❌ Responda a uma mensagem do ticket ou informe o ID: <code>/link #A1B2C3D4</code>');
      await replyHtml(ctx, `${await inviteUser(ctx, runtime, ticket)}\n\n🆔 Ticket: ${tag(ticket)}`);
    },
    fecharticket: async (ctx, { args, message }) => {
      const ticket = await findTicket(runtime, args, repliedMessage(message));
      if (!ticket) return replyHtml(ctx, '❌ Nenhum ticket aberto encontrado. Use: <code>/fecharticket #A1B2C3D4</code>');
      await close(ctx, runtime, ticket);
      await replyHtml(ctx, `✅ Ticket ${tag(ticket)} fechado com sucesso!`);
    },
    rgatendimento: async (ctx, { args, message }) => {
      const type = args.toLowerCase();
      if (!type) {
        const channels = await runtime.channels();
        const lines = Object.entries(TYPES).map(([key, text]) => {
          const channel = channels.find((item) => item.purpose === `ticket:${key}`);
          return `• <code>/rgatendimento ${key}</code> - ${text} (${channel ? channel.threadId ?? 'sem tópico' : 'não configurado'})`;
        });
        return replyHtml(ctx, `📋 <b>Tipos de atendimento disponíveis:</b>\n\n${lines.join('\n')}\n\n💡 <i>Use o comando dentro do tópico desejado. Com</i> <code>todos</code><i>, o mesmo tópico recebe todos os tipos.</i>`);
      }
      if (ctx.chat!.type === 'private') return replyHtml(ctx, '❌ Este comando só pode ser usado no grupo de atendimento.');
      const types = type === 'todos' ? Object.keys(TYPES) : type in TYPES ? [type] : [];
      if (!types.length) return replyHtml(ctx, `❌ Tipo "${esc(args)}" não é válido.\nUse /rgatendimento sem parâmetros para ver os tipos disponíveis.`);
      await runtime.registerCommunity(toChat(ctx.chat!)!);
      for (const item of types) await runtime.saveChannel(`ticket:${item}`, ctx.chat!.id, threadOf(message));
      const names = types.map((item) => TYPES[item]).join(', ');
      await logConfig(ctx, runtime, 'Atendimento', `Tópico de atendimento configurado: ${names}`);
      await replyHtml(ctx, `✅ <b>Tópico de atendimento configurado!</b>\n\n📌 <b>Tipo:</b> ${names}\n\nOs próximos tickets serão enviados para cá.`);
    },
  };
}

const ticketButtons = (id: string, linkText: string) => keyboard([[button(linkText, `create_link_${id}`)], [button('🔒 Encerrar Ticket', `close_ticket_${id}`)]]);

export function registerSupportButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, new RegExp(`^atendimento_(${Object.keys(TYPES).join('|')})$`), 'community', async (ctx, [, type]) => {
    const user = toUser(ctx.from!);
    const { created, ticket, channel } = await runtime.openTicket(user, type);
    if (!created) return ctx.answerCbQuery('⚠️ Você já possui um ticket em aberto!', { show_alert: true });
    const text = `🆕 <b>Novo Ticket de Atendimento</b>\n\n🆔 Ticket: ${tag(ticket)}\n👤 Usuário: ${mentionUser(user)}${user.username ? ` (@${user.username})` : ''}\n🆔 UserID: <code>${user.id}</code>\n📋 Tipo: ${label(ticket)}\n📅 Data: ${formatDateTime(new Date())}`;
    const notice = channel && await ctx.telegram.sendMessage(channel.chatId, text,
      sendExtra({ threadId: channel.threadId ?? undefined, markup: ticketButtons(ticket.id, '🔗 Criar Link de Atendimento') })).catch(() => null);
    if (!notice) {
      // Sem a equipe avisada o ticket ficaria aberto para sempre.
      await runtime.updateTicket(ticket.id, { status: 'closed' });
      return editHtml(ctx, '⚠️ O atendimento deste tipo ainda não está configurado. Fale com um administrador no grupo.');
    }
    await runtime.updateTicket(ticket.id, { serviceChatId: channel.chatId, serviceThreadId: channel.threadId, serviceMessageId: notice.message_id });
    await editHtml(ctx, `✅ <b>Ticket criado com sucesso!</b>\n\n🆔 Ticket: ${tag(ticket)}\n📋 Tipo: ${label(ticket)}\n\n💬 Descreva sua solicitação aqui: suas mensagens serão enviadas à equipe.\n\nℹ️ Você será notificado quando o atendimento começar.`);
  });

  registerAction(bot, runtime, /^(create_link|close_ticket)_([a-f0-9]{8})$/i, 'admin', async (ctx, [, action, id]) => {
    const ticket = await runtime.findTicket({ ticketId: id.toLowerCase() });
    if (!ticket) return ctx.answerCbQuery('⚠️ Este ticket já está fechado.', { show_alert: true });
    const message = ctx.callbackQuery!.message;
    const original = esc(message && 'text' in message ? message.text.split('\n\n🔗 Link criado por')[0] : '');
    const by = mentionUser(toUser(ctx.from!));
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
  const ticket = await runtime.findTicket({ userId: message.from!.id });
  if (!ticket?.serviceChatId) {
    await replyHtml(ctx, '❌ Você não possui atendimento ativo. Use /atendimento para abrir um novo ticket.');
    return;
  }
  const chatId = ticket.serviceChatId;
  const options = { replyTo: ticket.serviceMessageId ?? undefined, threadId: ticket.serviceThreadId ?? undefined };
  const header = `💬 <b>Resposta do Usuário</b> - Ticket ${tag(ticket)}\n👤 ${mentionPerson(ticket.user)}`;
  const body = message.text ? `\n\n${esc(message.text.slice(0, 3500))}` : '';
  const notice = await ctx.telegram.sendMessage(chatId, header + body, sendExtra(options));
  const { message_id: serviceMessageId } = message.text ? notice : await ctx.telegram.copyMessage(chatId, message.chat.id, message.message_id, {
    reply_parameters: { message_id: notice.message_id, allow_sending_without_reply: true }, message_thread_id: options.threadId });
  await runtime.addTicketMessage(ticket.id, { authorId: message.from!.id, fromStaff: false, text: message.text ?? message.caption ?? '[Mídia]', serviceMessageId });
  await replyHtml(ctx, '✅ Mensagem enviada para o atendimento.');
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
export async function admitToSupport(telegram: Telegram, runtime: BotRuntime, group: Community, user: TelegramUser): Promise<void> {
  if (await runtime.role(user.id, group.id)) return;
  const ticket = await runtime.findTicket({ userId: user.id });
  if (ticket?.status !== 'in_progress') {
    await telegram.banChatMember(group.chatId, user.id);
    await telegram.unbanChatMember(group.chatId, user.id);
    await sendPrivate(telegram, user.id, '⚠️ O grupo de atendimento é só para quem tem um ticket em andamento. Use /atendimento para abrir um.');
    return;
  }
  if (ticket.inviteLink) await telegram.revokeChatInviteLink(group.chatId, ticket.inviteLink).catch(() => undefined);
  await release(telegram, group.chatId, user.id).catch(() => undefined);
  await telegram.sendMessage(group.chatId,
    `👋 <b>Bem-vindo(a), ${mentionUser(user)}!</b>\n\n🎫 Você foi adicionado ao grupo para atendimento do ticket <b>${tag(ticket)}</b>\n📋 <b>Tipo:</b> ${label(ticket)}\n\n💬 Um administrador vai falar com você neste tópico.`,
    sendExtra({ threadId: ticket.serviceThreadId ?? undefined, replyTo: ticket.serviceMessageId ?? undefined }));
}
