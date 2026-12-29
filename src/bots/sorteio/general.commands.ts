import { BotRuntime } from '../../core/api/runtime';
import { CommandHandler } from '../../core/telegram/commands';
import { respond } from '../../core/telegram/customCommands';
import { helpText } from '../../core/telegram/help';
import { esc } from '../../core/telegram/html';
import { groupIdOf, isPrivateChat } from '../../core/telegram/message';
import { beginRegistration, startRegistration } from './mp.registration';
import { sendWelcome, waitForReceipt } from './onboarding';

export function generalCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    help: async (ctx, { args, context, message }) => {
      // No privado, o /start apresenta o bot e o Clubinho; nos grupos continua sendo a ajuda.
      if (message.text!.startsWith('/start') && isPrivateChat(ctx)) {
        // Quem começou num grupo chega aqui pelo botão, já na etapa certa.
        if (args === 'cadastro') return startRegistration(ctx, runtime);
        if (args === 'refazer') return beginRegistration(ctx, runtime);
        if (args === 'comprovante') return waitForReceipt(ctx, runtime);
        return sendWelcome(ctx, runtime);
      }
      const values = { first_name: esc(ctx.from!.first_name), commands: await helpText(runtime, context.role, groupIdOf(ctx)) };
      await respond(ctx, runtime, message.text!.startsWith('/start') ? 'help/start_group' : 'help', values, undefined, context);
    },
  };
}
