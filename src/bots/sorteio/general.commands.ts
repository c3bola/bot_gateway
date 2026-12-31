import { BotRuntime } from '../../core/api/runtime';
import { CommandHandler } from '../../core/telegram/commands';
import { respond } from '../../core/telegram/customCommands';
import { helpText } from '../../core/telegram/help';
import { esc } from '../../core/telegram/html';
import { groupIdOf, isPrivateChat } from '../../core/telegram/message';
import { showPix, showPlan } from './club.commands';
import { sendWelcome, showPaid } from './onboarding';

export function generalCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    help: async (ctx, { args, context, message }) => {
      // No privado, o /start apresenta o bot e o Clubinho; nos grupos continua sendo a ajuda.
      if (message.text!.startsWith('/start') && isPrivateChat(ctx)) {
        // Quem começou num grupo chega aqui pelo botão, já na etapa certa.
        // Os nomes antigos continuam em botões já enviados.
        if (['paguei', 'cadastro', 'refazer', 'comprovante'].includes(args)) return showPaid(ctx, runtime);
        if (args === 'plano') return showPlan(ctx, runtime);
        if (args === 'pix') return showPix(ctx, runtime);
        return sendWelcome(ctx, runtime);
      }
      const values = { first_name: esc(ctx.from!.first_name), commands: await helpText(runtime, context.role, groupIdOf(ctx)) };
      await respond(ctx, runtime, message.text!.startsWith('/start') ? 'help/start_group' : 'help', values, undefined, context);
    },
  };
}
