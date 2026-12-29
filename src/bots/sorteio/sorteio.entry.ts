import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Subscriber } from '../../core/api/types';
import { once } from '../../core/cache';
import { every, Schedule } from '../../core/jobs/schedule';
import { syncAllClub } from '../../core/telegram/clubTitle';
import { registerCommands } from '../../core/telegram/commands';
import { esc, formatDate, mentionPerson, saoPauloNow } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { messageOf, replyHtml, sendPrivate, sleep } from '../../core/telegram/message';
import { revokeSubscription } from './club.access';
import { clubCommands } from './club.commands';
import { registerUpgradeButtons } from './club.upgrade';
import { generalCommands } from './general.commands';
import { giveawayCommands, registerGiveawayButtons } from './giveaway.commands';
import { registerMercadoPagoPaymentButtons } from './mp.payments';
import { handleMercadoPagoRegistrationMessage, mercadoPagoCommands, registerMercadoPagoRegistrationButtons } from './mp.registration';
import { handleReceiptMessage, nudgeRegistration, receiptCommands, registerReminderButtons } from './onboarding';

const ROUTINE_TIME = '06:00';
const TWO_DAYS = 2 * 86_400;

export function setupSorteio(bot: Telegraf, runtime: BotRuntime): Schedule[] {
  // Antes de tudo, para valer depois de qualquer comando, botão ou mensagem.
  nudgeRegistration(bot, runtime);
  registerCommands(bot, runtime, {
    ...giveawayCommands(runtime), ...clubCommands(runtime), ...generalCommands(runtime), ...mercadoPagoCommands(runtime), ...receiptCommands(runtime),
  }, {
    sensitive: ['assinatura', 'cadastro', 'caixa', 'comprovante', 'sub', 'upgrade'],
    onAdminOnly: (ctx) => replyHtml(ctx, '❌ Apenas administradores podem usar este comando!'),
  });
  registerGiveawayButtons(bot, runtime);
  registerMercadoPagoRegistrationButtons(bot, runtime);
  registerMercadoPagoPaymentButtons(bot, runtime);
  registerUpgradeButtons(bot, runtime);
  registerReminderButtons(bot, runtime);

  bot.on('message', async (ctx) => {
    const message = messageOf(ctx);
    if (!message) return;
    if (await handleReceiptMessage(ctx, runtime, message)) return;
    await handleMercadoPagoRegistrationMessage(ctx, runtime, message);
  });

  // Duas instâncias avisariam o mesmo assinante duas vezes.
  if (runtime.isCopy) return [];
  return [every(300, `assinaturas de ${runtime.botId}`, async () => {
    const { date, time } = saoPauloNow();
    if (time >= ROUTINE_TIME && await once(`subscriptions:${runtime.botId}:${date}`, TWO_DAYS)) {
      await runDailySubscriptions(bot, runtime);
      await syncAllClub();
    }
  })];
}

/** Avisa quem está para vencer e retira o acesso de quem venceu. A API só devolve quem ainda não foi tratado. */
export async function runDailySubscriptions(bot: Telegraf, runtime: BotRuntime): Promise<void> {
  const { expiring, expired } = await runtime.dailySubscriptions();
  const failed: Subscriber[] = [];
  const kept: { subscriber: Subscriber; groups: string[] }[] = [];
  for (const subscriber of expiring) {
    if (subscriber.telegramId) {
      await sendPrivate(bot.telegram, subscriber.telegramId, `⏰ <b>Sua assinatura está quase no fim!</b>\n\n📆 <b>Válida até:</b> ${formatDate(subscriber.expiresAt)}\n\n💡 Use /pix para renovar e continuar no Clubinho.`);
    }
    await runtime.ackSubscription(subscriber.subscriptionId, 'expiry_notified');
    await sleep(100);
  }
  for (const subscriber of expired) {
    if (!subscriber.telegramId) {
      await runtime.ackSubscription(subscriber.subscriptionId, 'access_revoked');
      continue;
    }
    const result = await revokeSubscription(runtime, subscriber.subscriptionId, subscriber.telegramId);
    if (result.kept.length) kept.push({ subscriber, groups: result.kept });
    // Quem falhou volta na rotina de amanhã; o aviso sai só quando o acesso é de fato retirado.
    if (result.failed.length) failed.push(subscriber);
    else await sendPrivate(bot.telegram, subscriber.telegramId, '⌛ <b>Sua assinatura do Clubinho terminou.</b>\n\nO título e o acesso ao grupo exclusivo foram retirados.\n\n💡 Use /pix para assinar de novo quando quiser.');
    await sleep(500);
  }
  if (!expiring.length && !expired.length) return;
  const list = (title: string, people: Subscriber[]) => people.length ? `\n\n${title} (${people.length})\n${people.slice(0, 40).map((person) => `• ${mentionPerson(person)} · ${formatDate(person.expiresAt)}`).join('\n')}` : '';
  const keptText = kept.length ? `\n\n🏷️ <b>Tag não retirada</b> (${kept.length})\n${kept.slice(0, 20).map(({ subscriber, groups }) => `• ${mentionPerson(subscriber)}: ${groups.map(esc).join(', ')}`).join('\n')}\nConfira se o moderador do grupo pode editar tags de membros. Tento de novo amanhã.` : '';
  await sendLog(bot.telegram, runtime, 'subscription',
    `📅 <b>Rotina de Assinaturas</b>${list('⏰ <b>Avisados do vencimento</b>', expiring)}${list('❌ <b>Acesso retirado</b>', expired.filter((person) => !failed.includes(person)))}${list('⚠️ <b>Falha ao retirar</b>', failed)}${keptText}`);
}
