import { BotRuntime } from '../../core/api/runtime';
import { CommandHandler } from '../../core/telegram/commands';
import { esc, formatDate, mentionPerson, mentionUser } from '../../core/telegram/html';
import { repliedMessage, replyHtml, requirePrivate, sendPrivate, toUser } from '../../core/telegram/message';
import { logConfig, requireGroup } from './groups';

export function partnerCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    addpartner: async (ctx, { args, message }) => {
      const group = await requireGroup(ctx, runtime);
      if (!group) return;
      const target = repliedMessage(message)?.from;
      const [, name, description] = /^(\S+)\s+([\s\S]+)$/.exec(args) ?? [];
      if (!target || !name) {
        return replyHtml(ctx, '❌ Responda à mensagem do usuário com:\n<code>/addpartner [nome] [descrição]</code>\n\n<b>Exemplo:</b>\n<code>/addpartner LojaTop Parceiro oficial de produtos gamers</code>');
      }
      const user = toUser(target);
      const current = (await runtime.partners()).find((partner) => partner.user.telegramId === user.id);
      if (current) {
        return replyHtml(ctx, `❌ Este usuário já é parceiro!\n\n📋 Nome atual: ${esc(current.name)}\n🔗 Link: ${current.inviteLink ?? 'Não gerado'}\n\n💡 Use /rmpartner para remover primeiro.`);
      }
      const invite = await ctx.telegram.createChatInviteLink(group.chatId, { name: `Parceiro: ${name}`.slice(0, 32) }).catch(() => null);
      const partner = await runtime.savePartner(user, { name: name.slice(0, 100), description: description.slice(0, 1000), inviteLink: invite?.invite_link });
      const link = partner.inviteLink ? `\n\n🔗 <b>Seu link personalizado:</b>\n${partner.inviteLink}` : '';
      const notified = await sendPrivate(ctx.telegram, user.id,
        `🎉 <b>Você foi adicionado como Parceiro!</b>\n\n📋 <b>Nome:</b> ${esc(partner.name)}\n📝 <b>Descrição:</b> ${esc(partner.description)}${link}\n\n💡 Use /parceiro a qualquer momento para receber seu link novamente.\n\n`
        + '📌 <b>Como divulgar:</b>\nEnvie foto/vídeo com a hashtag <b>#parceiro</b> ou <b>#parceira</b> que seu post será fixado automaticamente!');
      await logConfig(ctx, runtime, group.name, `➕ Novo parceiro: ${mentionUser(user)} (${esc(partner.name)})`);
      await replyHtml(ctx, `✅ <b>Parceiro adicionado com sucesso!</b>\n\n👤 Usuário: ${mentionUser(user)}\n📋 Nome: ${esc(partner.name)}\n📝 Descrição: ${esc(partner.description)}\n`
        + `${partner.inviteLink ? '🔗 Link personalizado criado.' : '⚠️ Não consegui criar o link de convite.'}${notified ? '' : '\n💡 A pessoa ainda não iniciou o bot; peça para usar /parceiro no privado.'}`);
    },
    rmpartner: async (ctx, { args, message }) => {
      const id = repliedMessage(message)?.from?.id ?? Number(args);
      if (!id) return replyHtml(ctx, '❌ Responda à mensagem do parceiro ou informe o ID: <code>/rmpartner 123456789</code>');
      await runtime.removePartner(id);
      await logConfig(ctx, runtime, 'Parceiros', `➖ Parceiro removido: <code>${id}</code>`);
      await replyHtml(ctx, '✅ Parceiro removido.');
    },
    listpartners: async (ctx) => {
      const partners = await runtime.partners();
      const lines = partners.slice(0, 40).map((partner, index) =>
        `${index + 1}. <b>${esc(partner.name)}</b> - ${mentionPerson(partner.user)}\n   📊 Posts em 30 dias: ${partner.posts}`);
      await replyHtml(ctx, `🤝 <b>Parceiros</b> (${partners.length})\n\n${lines.join('\n\n') || '<i>Nenhum parceiro cadastrado.</i>'}`);
    },
    partnerposts: async (ctx, { args }) => {
      const limit = Math.min(50, Math.max(1, Number(args) || 10));
      const partners = (await runtime.partners()).filter((partner) => partner.posts).sort((a, b) => b.posts - a.posts).slice(0, limit);
      await replyHtml(ctx, `📊 <b>Divulgações nos últimos 30 dias</b>\n\n${partners.map((partner, index) => `${index + 1}. <b>${esc(partner.name)}</b>: ${partner.posts}`).join('\n') || '<i>Nenhuma divulgação registrada.</i>'}`);
    },
    parceiro: async (ctx) => {
      if (!await requirePrivate(ctx)) return;
      const partner = (await runtime.partners()).find((item) => item.user.telegramId === ctx.from!.id);
      if (!partner) return replyHtml(ctx, '❌ Você não está cadastrado como parceiro.\n\n💡 Entre em contato com um administrador para se tornar parceiro, ou use /atendimento.');
      await replyHtml(ctx, `🎉 <b>Informações do Parceiro</b>\n\n📋 <b>Nome:</b> ${esc(partner.name)}\n📝 <b>Descrição:</b> ${esc(partner.description ?? '-')}\n📊 <b>Posts em 30 dias:</b> ${partner.posts}\n📅 <b>Parceiro desde:</b> ${formatDate(partner.createdAt)}\n\n`
        + `🔗 <b>Seu link personalizado:</b>\n${partner.inviteLink ?? 'Ainda não gerado. Fale com um administrador.'}\n\n📌 <b>Como divulgar:</b>\nEnvie foto/vídeo no grupo com a hashtag <b>#parceiro</b> ou <b>#parceira</b> na legenda.\nSeu post será fixado automaticamente!`);
    },
  };
}
