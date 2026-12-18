import { BotRuntime } from '../../core/api/runtime';
import { Subscriber, TelegramUser } from '../../core/api/types';
import { applyTitle, CLUB_TITLE, MAX_TITLE, removeClubAccess, TitleResult, titleSummary } from '../../core/telegram/clubTitle';
import { CommandHandler } from '../../core/telegram/commands';
import { helpText } from '../../core/telegram/help';
import { esc, formatDate, formatDateTime, fullName, mention, mentionPerson, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { repliedMessage, replyHtml, requirePrivate, threadOf, toChat, toUser } from '../../core/telegram/message';
import { groupKey, groupList, logConfig, pickGroups, requireGroup } from './groups';
import { LOG_KINDS, logKind } from './logs';
import { isClosed } from './nightmode';
import { isChatAdmin, memberStatus } from './permissions';

const onOff = (value: boolean): string => value ? '✅' : '❌';

export function groupCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    help: async (ctx, { context }) => replyHtml(ctx, await helpText(runtime, context.role)),

    myid: async (ctx) => {
      const user = toUser(ctx.from!);
      await replyHtml(ctx, `👤 <b>Suas Informações</b>\n\n<b>Nome:</b> ${esc(fullName(user))}\n<b>Username:</b> ${user.username ? `@${user.username}` : 'não possui'}\n<b>ID:</b> <code>${user.id}</code>`);
    },

    getidmsg: async (ctx, { message }) => {
      const replied = message.reply_to_message;
      if (!replied) return replyHtml(ctx, '❌ Por favor, responda a uma mensagem para obter o ID dela.');
      await replyHtml(ctx, `📝 <b>Informações da Mensagem</b>\n\n<b>🆔 Message ID:</b> <code>${replied.message_id}</code>\n<b>💬 Chat ID:</b> <code>${replied.chat.id}</code>\n<b>📂 Chat Type:</b> ${replied.chat.type}\n`
        + `${replied.message_thread_id ? `<b>🧵 Thread ID:</b> <code>${replied.message_thread_id}</code>\n` : ''}${replied.from ? `<b>👤 De:</b> ${mentionUser(toUser(replied.from))}\n<b>🆔 User ID:</b> <code>${replied.from.id}</code>\n` : ''}`
        + `<b>📅 Data:</b> ${formatDateTime(new Date(replied.date * 1000))}`);
    },

    registergroup: async (ctx) => {
      const chat = toChat(ctx.chat!);
      if (!chat) return replyHtml(ctx, '❌ Use este comando dentro do grupo que deseja registrar.');
      if (!isChatAdmin(await memberStatus(ctx.telegram, chat.id, ctx.from!.id))) return replyHtml(ctx, '❌ Você precisa ser administrador deste grupo para registrá-lo.');
      if (!isChatAdmin(await memberStatus(ctx.telegram, chat.id, ctx.botInfo.id))) return replyHtml(ctx, '❌ Preciso ser administrador do grupo. Me promova e tente de novo.');
      const memberCount = await ctx.telegram.getChatMembersCount(chat.id).catch(() => undefined);
      const group = await runtime.registerCommunity({ ...chat, memberCount });
      await logConfig(ctx, runtime, group.name, 'Grupo registrado');
      await replyHtml(ctx, `✅ <b>Grupo registrado!</b>\n\n📋 <b>Nome:</b> ${esc(group.name)}\n🆔 <b>ID:</b> <code>${group.chatId}</code>\n📂 <b>Tipo:</b> ${group.type}${memberCount ? `\n👥 <b>Membros:</b> ${memberCount}` : ''}\n\nUse /config no privado para ajustar as configurações.`);
    },

    unregistergroup: async (ctx) => {
      const group = await requireGroup(ctx, runtime);
      if (!group) return;
      await runtime.updateCommunity(group.chatId, { isEnabled: false });
      await logConfig(ctx, runtime, group.name, 'Registro do grupo removido');
      await replyHtml(ctx, '✅ Registro removido. As configurações foram guardadas; use /registergroup para voltar.');
    },

    listgroups: async (ctx) => {
      const groups = await runtime.communities();
      await replyHtml(ctx, `📋 <b>Grupos registrados</b> (${groups.length})\n\n${groups.map((group) => `${group.type !== 'channel' ? '👥' : '📢'} <b>${esc(group.name)}</b>${group.isVip ? ' ⭐' : ''}\n   <code>${groupKey(group.name)}</code> · <code>${group.chatId}</code>`).join('\n').slice(0, 3900) || '<i>Nenhum grupo registrado.</i>'}`);
    },

    groupstatus: async (ctx) => {
      const groups = await runtime.groups();
      const blocks = groups.map((group) => {
        const set = group.config.permissions[group.state.nightActive ? 'nightMode' : 'general'];
        return `<b>${esc(group.name)}</b>\n${isClosed(group) ? '🔒 Fechado' : '🔓 Aberto'}${group.state.nightActive ? ' (modo noturno)' : ''}\n🆔 <code>${group.chatId}</code>\n`
          + `  ${onOff(set.sendMessages && !isClosed(group))} Mensagens  ${onOff(set.sendMedia && !isClosed(group))} Mídia  ${onOff(set.sendStickers && !isClosed(group))} Stickers/GIFs`;
      });
      await replyHtml(ctx, `📊 <b>Status dos Grupos</b>\n\n<b>Total:</b> ${groups.length} grupos\n\n${blocks.join('\n\n').slice(0, 3800)}\n\n💡 Use /close ou /open para controlar os grupos`);
    },

    logoi: async (ctx, { args, message }) => {
      const [first, target] = args.split(/\s+/);
      if (/^regras?$/i.test(first)) return saveRulesChannel(target);
      const kind = first ? logKind(first) : null;
      if (!kind) {
        const channels = await runtime.channels();
        const lines = Object.entries(LOG_KINDS).map(([key, name]) => `${onOff(channels.some((channel) => channel.purpose === `log:${key}`))} <code>/logoi ${key}</code> - ${name}`);
        return replyHtml(ctx, `📋 <b>Tipos de log</b>\n\n${lines.join('\n')}\n\n💡 Use o comando dentro do tópico que deve receber o log.\n\n📜 <b>Canal de regras</b> ${onOff(channels.some((channel) => channel.purpose === 'rules'))}\n<code>/logoi regras @canal</code>`);
      }
      if (ctx.chat!.type === 'private') return replyHtml(ctx, '❌ Use este comando no grupo de logs, dentro do tópico desejado.');
      await runtime.saveChannel(`log:${kind}`, ctx.chat!.id, threadOf(message));
      await replyHtml(ctx, `✅ Os logs de <b>${LOG_KINDS[kind]}</b> serão enviados para cá.`);

      async function saveRulesChannel(reference?: string): Promise<unknown> {
        const chat = reference && /^(@\w+|-\d+)$/.test(reference) ? await ctx.telegram.getChat(reference).catch(() => null) : null;
        if (chat?.type !== 'channel') return replyHtml(ctx, '❌ Canal não encontrado. Me adicione ao canal como administrador e use <code>/logoi regras @canal</code>.');
        await runtime.saveChannel('rules', chat.id);
        await logConfig(ctx, runtime, chat.title, 'Canal de regras definido');
        return replyHtml(ctx, `✅ <b>${esc(chat.title)}</b> é o canal de regras.`);
      }
    },

    listtopics: async (ctx, { message }) => {
      const group = await requireGroup(ctx, runtime);
      if (!group) return;
      // Responder à mensagem de criação do tópico o inclui na lista, como no bot antigo.
      const created = message.reply_to_message && 'forum_topic_created' in message.reply_to_message
        ? message.reply_to_message.forum_topic_created as { name: string } : null;
      let { topics } = group.config;
      if (created && message.message_thread_id) {
        topics = [...topics.filter((topic) => topic.id !== message.message_thread_id), { id: message.message_thread_id, name: created.name, status: 'open' }];
        await runtime.updateCommunity(group.chatId, { config: { topics } });
      }
      await replyHtml(ctx, `📋 <b>Tópicos de ${esc(group.name)}</b>\n\n${topics.map((topic) => `${topic.status === 'open' ? '🟢' : '🔴'} ${esc(topic.name)} · <code>${topic.id}</code>`).join('\n') || '<i>Nenhum tópico registrado. Use este comando dentro de um tópico para incluí-lo.</i>'}`);
    },

    addadmin: async (ctx, { args, message }) => {
      const replied = repliedMessage(message)?.from;
      const id = replied?.id ?? Number(args.split(/\s+/)[0]);
      if (!id || replied?.is_bot) return replyHtml(ctx, '❌ Responda à mensagem da pessoa ou informe o ID: <code>/addadmin 123456789</code>');
      const user: TelegramUser = replied ? toUser(replied) : { id };
      const admin = await runtime.addAdmin(user, 'admin', ctx.from!.id);
      await logConfig(ctx, runtime, 'Administração', `➕ Novo administrador: ${mentionPerson(admin.user)}`);
      await replyHtml(ctx, `✅ ${mentionPerson(admin.user)} agora é administrador do bot.`);
    },

    rmadmin: async (ctx, { args, message }) => {
      const id = repliedMessage(message)?.from?.id ?? Number(args.split(/\s+/)[0]);
      if (!id) return replyHtml(ctx, '❌ Responda à mensagem da pessoa ou informe o ID: <code>/rmadmin 123456789</code>');
      await runtime.removeAdmin(id, ctx.from!.id);
      await logConfig(ctx, runtime, 'Administração', `➖ Administrador removido: <code>${id}</code>`);
      await replyHtml(ctx, `✅ ${mention(id, String(id))} não é mais administrador do bot.`);
    },

    listadmins: async (ctx) => {
      const names = { owner: '👑 Dono', admin: '🛡️ Administrador', moderator: '👮 Moderador' };
      const admins = await runtime.admins();
      await replyHtml(ctx, `👥 <b>Administradores do bot</b> (${admins.length})\n\n${admins.map((admin) => `${names[admin.role]}: ${mentionPerson(admin.user)}${admin.groupName ? ` (${esc(admin.groupName)})` : ''}\n   <code>${admin.user.telegramId ?? '-'}</code>`).join('\n')}`);
    },

    tag: async (ctx, { args, context }) => {
      if (!await requirePrivate(ctx)) return;
      const userId = ctx.from!.id;
      if (!context.isSubscriber) return replyHtml(ctx, '❌ <b>Você não está no Clubinho</b>\n\nA escolha do título é um benefício da assinatura.');
      if (!args) {
        const member = (await runtime.subscribers()).find((item) => item.telegramId === userId);
        return replyHtml(ctx, `⭐ <b>Informações do Clubinho</b>\n\n<b>🏷️ Cargo atual:</b> ${esc(member?.customTag ?? CLUB_TITLE)}\n<b>📅 Válido até:</b> ${member ? formatDate(member.expiresAt) : '-'}\n\n<b>💡 Para alterar:</b>\n<code>/tag novo_cargo</code>\n\n<b>⚠️ Limite:</b> ${MAX_TITLE} caracteres`);
      }
      if (args.length > MAX_TITLE) return replyHtml(ctx, `❌ <b>Cargo muito longo!</b>\n\nO Telegram permite no máximo <b>${MAX_TITLE} caracteres</b>; o seu tem ${args.length}.`);
      await runtime.saveClubTag(userId, args);
      const result = await applyTitle(ctx.telegram, (await runtime.groups()).filter((group) => !group.isVip), userId, args);
      await sendLog(ctx.telegram, runtime, 'clubinho', `#CLUBINHO 🏷️ <b>Cargo Atualizado</b>\n\n<b>👤 Usuário:</b> ${mentionUser(toUser(ctx.from!))}\n<b>🆔 ID:</b> <code>${userId}</code>\n<b>🏷️ Cargo novo:</b> ${esc(args)}\n\n${titleSummary(result)}`);
      await replyHtml(ctx, `✅ <b>Cargo Atualizado!</b>\n\n<b>🏷️ Novo Cargo:</b> ${esc(args)}\n\n${titleSummary(result)}`);
    },

    settag: async (ctx, { args }) => {
      if (!await requirePrivate(ctx)) return;
      const [first, ...rest] = args.split('#');
      const groups = rest.length ? pickGroups(await runtime.groups(), first) : await runtime.groups();
      const title = (rest.length ? rest.join('#') : args).trim();
      if (!title) return replyHtml(ctx, `🏷️ <b>Como usar o comando /settag</b>\n\n<code>/settag Minha Tag</code> - em todos os grupos\n<code>/settag grupo#Minha Tag</code> - em um grupo\n\n<b>Grupos:</b>\n${groupList(groups)}\n\n<b>⚠️ Limite:</b> ${MAX_TITLE} caracteres`);
      if (title.length > MAX_TITLE) return replyHtml(ctx, `❌ <b>Tag muito longa!</b> O limite é de ${MAX_TITLE} caracteres.`);
      if (!groups.length) return replyHtml(ctx, '❌ <b>Grupo não encontrado!</b> Use /settag sem argumentos para ver os grupos disponíveis.');
      const result: TitleResult = { updated: [], failed: [] };
      for (const group of groups) {
        if (await memberStatus(ctx.telegram, group.chatId, ctx.from!.id) !== 'administrator') continue;
        await ctx.telegram.setChatAdministratorCustomTitle(group.chatId, ctx.from!.id, title).then(() => result.updated.push(group.name), () => result.failed.push(group.name));
      }
      await logConfig(ctx, runtime, 'Administração', `🏷️ Tag alterada para ${esc(title)}`);
      await replyHtml(ctx, `${result.updated.length ? '✅ <b>Tag Atualizada!</b>' : '⚠️ <b>Nenhuma tag alterada.</b>'}\n\n${titleSummary(result)}${result.failed.length ? '\n\n💡 Só consigo mudar a tag de administradores promovidos por mim.' : ''}`);
    },

    listclub: async (ctx) => {
      if (!await requirePrivate(ctx)) return;
      const members: Subscriber[] = [...await runtime.subscribers('Ativo'), ...await runtime.subscribers('Expirando')];
      const lines = members.map((member, index) => `${index + 1}. ${mentionPerson(member)}\n   🏷️ ${esc(member.customTag ?? CLUB_TITLE)} · 📅 até ${formatDate(member.expiresAt)}`);
      await replyHtml(ctx, `⭐ <b>Membros do Clubinho</b> (${members.length})\n\n${lines.join('\n').slice(0, 3800) || '<i>Nenhum membro no Clubinho.</i>'}`);
    },

    rmclub: async (ctx, { args, message }) => {
      const id = repliedMessage(message)?.from?.id ?? Number(args);
      if (!id) return replyHtml(ctx, '❌ Responda à mensagem da pessoa ou informe o ID: <code>/rmclub 123456789</code>');
      const result = await removeClubAccess(ctx.telegram, await runtime.groups(), id);
      await sendLog(ctx.telegram, runtime, 'clubinho', `#CLUBINHO ➖ <b>Título removido</b>\n\n<b>🆔 ID:</b> <code>${id}</code>\n<b>👮 Por:</b> ${mentionUser(toUser(ctx.from!))}\n\n${titleSummary(result)}`);
      await replyHtml(ctx, `${result.updated.length ? '✅ Título do Clubinho removido.' : '⚠️ Essa pessoa não tem título do Clubinho nos grupos.'}\n\n${titleSummary(result)}\n\n💡 A assinatura não foi alterada. Para cancelar, use /suspend no bot de sorteios.`);
    },
  };
}
