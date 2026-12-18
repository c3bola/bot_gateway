import { BotRuntime } from '../../core/api/runtime';
import { BotRole } from '../../core/api/types';
import { CommandHandler } from '../../core/telegram/commands';
import { helpText } from '../../core/telegram/help';
import { esc, mentionPerson, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { repliedMessage, replyHtml, threadOf, toChat, toUser } from '../../core/telegram/message';

/** `erro` é o tópico que o gateway usa para falhas de qualquer bot. */
const LOG_KINDS: Record<string, { purpose: string; label: string }> = {
  settings: { purpose: 'log:settings', label: 'Alterações de configurações' },
  basic: { purpose: 'log:basic', label: 'Ações básicas (cadastros, tags)' },
  raffle: { purpose: 'log:raffle', label: 'Sorteios e participações' },
  subscription: { purpose: 'log:subscription', label: 'Assinaturas' },
  admin: { purpose: 'log:admin', label: 'Ações administrativas' },
  error: { purpose: 'log:erro', label: 'Erros do sistema' },
};
const ROLES: Record<BotRole, string> = { owner: '👑 <b>Donos</b>', admin: '⭐ <b>Administradores</b>', moderator: '👮 <b>Moderadores</b>' };
const isRole = (value: string): value is BotRole => value in ROLES;

export function generalCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    help: async (ctx, { context, message }) => {
      const welcome = message.text!.startsWith('/start') ? `👋 Olá, <b>${esc(ctx.from!.first_name)}</b>! Você já está registrado e pode participar dos sorteios.\n\n` : '';
      await replyHtml(ctx, `${welcome}${await helpText(runtime, context.role)}\n\n🎯 <b>Como participar:</b> toque em "Participar do sorteio" na mensagem do grupo e aguarde o resultado.`);
    },

    adduser: async (ctx, { message }) => {
      const target = repliedMessage(message)?.from;
      if (!target || ctx.chat!.type === 'private') return replyHtml(ctx, '❌ Use este comando no grupo, respondendo à mensagem da pessoa.');
      if (target.is_bot) return replyHtml(ctx, '❌ Não é possível registrar bots!');
      const user = toUser(target);
      await runtime.context(user, toChat(ctx.chat!));
      await sendLog(ctx.telegram, runtime, 'basic', `➕ <b>Usuário adicionado</b>\n\n👤 ${mentionUser(user)} · <code>${user.id}</code>\n👮 <b>Por:</b> ${mentionUser(toUser(ctx.from!))}`);
      await replyHtml(ctx, `✅ <b>Usuário registrado!</b>\n\n👤 ${mentionUser(user)}\n🆔 <code>${user.id}</code>\n\n💡 Agora pode participar dos sorteios.`);
    },

    newadm: async (ctx, { args, message, context }) => {
      if (context.role !== 'owner') return replyHtml(ctx, '❌ Apenas o dono do bot pode adicionar administradores!');
      const [id, scope = '', role = 'moderator'] = args.toLowerCase().split(/\s+/);
      const chat = toChat(ctx.chat!);
      if (!/^\d{5,15}$/.test(id) || !['global', 'group'].includes(scope) || !isRole(role)) {
        return replyHtml(ctx, '❌ <b>Uso incorreto!</b>\n\n<b>Todos os grupos:</b>\n<code>/newadm ID global [owner|admin|moderator]</code>\n\n<b>Só neste grupo:</b>\n<code>/newadm ID group [owner|admin|moderator]</code>\n\n<b>Exemplo:</b> <code>/newadm 123456789 global admin</code>');
      }
      if (scope === 'group' && !chat) return replyHtml(ctx, '❌ Para um grupo específico, use o comando dentro do grupo.');
      const replied = repliedMessage(message)?.from;
      const admin = await runtime.addAdmin(replied?.id === Number(id) ? toUser(replied) : { id: Number(id) }, role, ctx.from!.id, scope === 'group' ? chat!.id : undefined);
      const details = `👤 ${mentionPerson(admin.user)} · <code>${id}</code>\n🔐 <b>Nível:</b> ${role}\n${scope === 'global' ? '🌐 Todos os grupos' : `📍 ${esc(chat!.title)}`}`;
      await sendLog(ctx.telegram, runtime, 'admin', `👮 <b>Novo administrador</b>\n\n${details}\n👑 <b>Por:</b> ${mentionUser(toUser(ctx.from!))}`);
      await replyHtml(ctx, `✅ <b>Administrador adicionado!</b>\n\n${details}`);
    },

    admins: async (ctx) => {
      const admins = await runtime.admins();
      const sections = (Object.keys(ROLES) as BotRole[]).map((role) => {
        const people = admins.filter((admin) => admin.role === role);
        return people.length ? `${ROLES[role]}\n${people.map((admin) => `• ${mentionPerson(admin.user)} (<code>${admin.user.telegramId ?? '-'}</code>)${admin.groupName ? ` · ${esc(admin.groupName)}` : ''}`).join('\n')}` : '';
      });
      await replyHtml(ctx, `👥 <b>Lista de Administradores</b>\n\n${sections.filter(Boolean).join('\n\n') || '<i>Nenhum administrador cadastrado.</i>'}`);
    },

    log: async (ctx, { args, message, context }) => {
      if (context.role !== 'owner') return replyHtml(ctx, '❌ Apenas o dono do bot pode configurar logs!');
      const name = args.toLowerCase();
      const kind = name in LOG_KINDS ? LOG_KINDS[name] : null;
      if (!kind) {
        const purposes = new Set((await runtime.channels()).map((channel) => channel.purpose));
        const lines = Object.entries(LOG_KINDS).map(([key, { purpose, label }]) => `${purposes.has(purpose) ? '✅' : '❌'} <code>/log ${key}</code> - ${label}`);
        return replyHtml(ctx, `📋 <b>Logs do bot</b>\n\n${lines.join('\n')}\n\n💡 Use o comando dentro do tópico que deve receber cada log.`);
      }
      if (ctx.chat!.type === 'private') return replyHtml(ctx, '❌ Use este comando no grupo de logs, dentro do tópico desejado.');
      await runtime.saveChannel(kind.purpose, ctx.chat!.id, threadOf(message));
      await replyHtml(ctx, `✅ Os logs de <b>${kind.label}</b> serão enviados para cá.`);
    },
  };
}
