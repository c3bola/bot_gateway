import { BotRuntime } from '../../core/api/runtime';
import { CommandHandler } from '../../core/telegram/commands';
import { esc, formatDate } from '../../core/telegram/html';
import { replyHtml, requirePrivate } from '../../core/telegram/message';

export function partnerCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    parceiro: async (ctx) => {
      if (!await requirePrivate(ctx)) return;
      const partner = (await runtime.partners()).find((item) => item.user.telegramId === ctx.from!.id);
      if (!partner) return replyHtml(ctx, '❌ Você não está cadastrado como parceiro.\n\n💡 Entre em contato com um administrador para se tornar parceiro, ou use /atendimento.');
      await replyHtml(ctx, `🎉 <b>Informações do Parceiro</b>\n\n📋 <b>Nome:</b> ${esc(partner.name)}\n📝 <b>Descrição:</b> ${esc(partner.description ?? '-')}\n📊 <b>Posts em 30 dias:</b> ${partner.posts}\n📅 <b>Parceiro desde:</b> ${formatDate(partner.createdAt)}\n\n`
        + `🔗 <b>Seu link personalizado:</b>\n${partner.inviteLink ?? 'Ainda não gerado. Fale com um administrador.'}\n\n📌 <b>Como divulgar:</b>\nEnvie foto/vídeo no grupo com a hashtag <b>#parceiro</b> ou <b>#parceira</b> na legenda.\nSeu post será fixado automaticamente!`);
    },
  };
}
