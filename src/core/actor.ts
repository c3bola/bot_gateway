import { AsyncLocalStorage } from 'async_hooks';
import { Telegraf } from 'telegraf';

const actor = new AsyncLocalStorage<number | undefined>();

/** Quem mandou a mensagem ou apertou o botão que está sendo tratado. As rotinas do bot não têm ninguém. */
export const currentActor = (): number | undefined => actor.getStore();

/** As chamadas à API feitas a partir daqui levam a pessoa, para a auditoria saber quem mudou o quê. */
export function registerActor(bot: Telegraf): void {
  bot.use((ctx, next) => actor.run(ctx.from?.id, next));
}
