import { BotRuntime } from '../../core/api/runtime';
import { CommandHandler } from '../../core/telegram/commands';
import { helpText } from '../../core/telegram/help';
import { esc } from '../../core/telegram/html';
import { groupIdOf, replyHtml } from '../../core/telegram/message';
import { sendWelcome } from './onboarding';

export function generalCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    help: async (ctx, { context, message }) => {
      // No privado, o /start apresenta o bot e o Clubinho; nos grupos continua sendo a ajuda.
      if (message.text!.startsWith('/start') && ctx.chat?.type === 'private') return sendWelcome(ctx, runtime);
      const welcome = message.text!.startsWith('/start') ? `👋 Olá, <b>${esc(ctx.from!.first_name)}</b>! Você já está registrado e pode participar dos sorteios.\n\n` : '';
      await replyHtml(ctx, `${welcome}${await helpText(runtime, context.role, groupIdOf(ctx))}\n\n🎯 <b>Como participar:</b> toque em "Participar do sorteio" na mensagem do grupo e aguarde o resultado.`);
    },
  };
}
