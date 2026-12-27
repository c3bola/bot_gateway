import { BotRuntime } from '../../core/api/runtime';
import { CommandHandler } from '../../core/telegram/commands';
import { respond } from '../../core/telegram/customCommands';
import { helpText } from '../../core/telegram/help';
import { esc } from '../../core/telegram/html';
import { groupIdOf } from '../../core/telegram/message';
import { sendWelcome } from './onboarding';

export function generalCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    help: async (ctx, { context, message }) => {
      // No privado, o /start apresenta o bot e o Clubinho; nos grupos continua sendo a ajuda.
      if (message.text!.startsWith('/start') && ctx.chat?.type === 'private') return sendWelcome(ctx, runtime);
      const values = { first_name: esc(ctx.from!.first_name), commands: await helpText(runtime, context.role, groupIdOf(ctx)) };
      await respond(ctx, runtime, message.text!.startsWith('/start') ? 'help/start_group' : 'help', values, undefined, context);
    },
  };
}
