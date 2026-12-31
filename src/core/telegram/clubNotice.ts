import type { Telegram } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import { BotRuntime } from '../api/runtime';
import { ClubRights, TelegramUser } from '../api/types';
import { cached, forget } from '../cache';
import { activeBots, RunningBot } from '../running';
import { exclusiveGroups, fetchMember, isAbsent } from './clubTitle';
import { esc, formatDate, formatMoney, mentionUser, saoPauloNow } from './html';
import { sendLog } from './logs';
import { keyboard, sendPrivate, withRetry } from './message';

const DAY_MS = 86_400_000;
const INVITE_DAYS = 7;
/** Pedir o /plano várias vezes seguidas devolve o mesmo convite, em vez de criar um a cada vez. */
const INVITE_CACHE_SECONDS = 3600;
const inviteKey = (chatId: number, userId: number): string => `club-invite:${chatId}:${userId}`;
export const forgetClubInvite = (chatId: number, userId: number): Promise<void> => forget(inviteKey(chatId, userId));

export const daysLeft = (date: string): number => Math.round((Date.parse(date) - Date.parse(saoPauloNow().date)) / DAY_MS);
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** O que o plano da pessoa dá, uma linha por benefício. Os nomes são escritos no painel, e a API monta a lista: é a mesma dos sites. */
export const benefitLines = ({ perks = [] }: Pick<ClubRights, 'perks'>): string[] => perks.map(({ icon, name }) => `${icon} ${esc(name)}`);

/** Quem já está no grupo do Clubinho recebe o endereço dele; quem não está, um convite que só serve para uma entrada. */
export async function clubGroupButtons(userId: number): Promise<{ text: string; url: string }[]> {
  const buttons: { text: string; url: string }[] = [];
  for (const group of await exclusiveGroups()) {
    for (const { telegraf: { telegram }, runtime } of activeBots()) {
      if (!(await runtime.communities()).some((item) => item.chatId === group.chatId)) continue;
      try {
        const member = await fetchMember(telegram, group.chatId, userId);
        // Banido no grupo: o convite não funcionaria, e a revisão é com a equipe.
        if (member?.status === 'kicked') break;
        const url = isAbsent(member)
          ? await cached(inviteKey(group.chatId, userId), INVITE_CACHE_SECONDS, async () => (await withRetry(() => telegram.createChatInviteLink(group.chatId, {
            name: `Clubinho ${userId}`, member_limit: 1, expire_date: Math.floor((Date.now() + INVITE_DAYS * DAY_MS) / 1000) }))).invite_link)
          : `https://t.me/c/${String(group.chatId).replace(/^-100/, '')}/1`;
        buttons.push({ text: `${isAbsent(member) ? '🚪 Entrar em' : '💬 Abrir'} ${group.name}`, url });
        break;
      } catch (error) {
        console.warn(`[Clubinho] ${runtime.botId} não conseguiu o link de ${group.name}:`, error instanceof Error ? error.message : error);
      }
    }
  }
  return buttons;
}

export interface Confirmation { html: string; markup?: InlineKeyboardMarkup }

/** Aviso de assinatura nova ou renovada, igual para o /sub, o painel e o Pix automático. Nulo quando não há assinatura vigente. */
export async function clubConfirmation(runtime: BotRuntime, userId: number, extraLines: string[] = []): Promise<Confirmation | null> {
  const [rights, payments] = await Promise.all([runtime.clubRights(userId), runtime.payments(userId)]);
  if (!rights) return null;
  const benefits = benefitLines(rights);
  const buttons = rights.isSuspended ? [] : await clubGroupButtons(userId);
  const html = [
    payments[0]?.isUpgrade ? '⬆️ <b>Upgrade feito!</b> O novo plano já está valendo.' : payments.length > 1 ? '🎉 <b>Assinatura renovada!</b>' : '🎉 <b>Assinatura confirmada! Boas-vindas ao Clubinho!</b>', '',
    `📦 <b>Plano:</b> ${esc(rights.planName)}`, ...(rights.expiresAt
      ? [`📆 <b>Válida até:</b> ${formatDate(rights.expiresAt)}`, `⏰ <b>Restam:</b> ${plural(daysLeft(rights.expiresAt), 'dia', 'dias')}`] : []), ...(payments[0] ? [`💰 <b>Valor pago:</b> ${formatMoney(payments[0].amount)}`] : []), ...extraLines,
    ...(rights.isSuspended ? ['', '⏸️ Os benefícios estão suspensos por uma punição em vigor. Use /atendimento no bot de moderação para pedir revisão.']
      : benefits.length ? ['', '⭐ <b>Seus benefícios</b>', ...benefits] : []),
    ...(buttons.some((item) => item.url.includes('/+') || item.url.includes('joinchat')) ? ['', `🚪 O convite para o grupo é só seu, serve para uma entrada e vale por ${INVITE_DAYS} dias.`] : []),
    '', 'Use /plano para ver o seu plano quando quiser.',
  ].join('\n');
  return { html, markup: buttons.length ? keyboard(buttons.map((item) => [item])) : undefined };
}

/**
 * Quem foi desbanido está fora dos grupos e não vê aviso nenhum neles: a mensagem vai no privado, com o convite do Clubinho para quem
 * assina. Sai pelo primeiro bot que a pessoa já iniciou. Falso quando nenhum pôde entregar.
 */
export async function notifyUnbanned(userId: number, groupName: string | null): Promise<boolean> {
  const senders = ['guardaoi', 'sorteio'].flatMap((kind) => activeBots().filter((bot) => bot.kind === kind));
  const rights = await senders[0]?.runtime.clubRights(userId).catch(() => null);
  const isBack = Boolean(rights && !rights.isSuspended);
  const buttons = isBack ? await clubGroupButtons(userId) : [];
  const html = [`🔓 <b>O seu banimento foi retirado</b>`, '', groupName ? `Você já pode voltar a <b>${esc(groupName)}</b>.` : 'Você já pode voltar aos grupos da comunidade.',
    ...(isBack ? ['', '⭐ Os seus benefícios do Clubinho estão valendo de novo.'] : [])].join('\n');
  for (const { telegraf: { telegram } } of senders) if (await sendPrivate(telegram, userId, html, buttons.length ? keyboard(buttons.map((item) => [item])) : undefined)) return true;
  return false;
}

/** No bot, quem registra a escolha do plano é o próprio botão; no site, a equipe fica sabendo por aqui. */
async function logSiteChoice(telegram: Telegram, runtime: BotRuntime, userId: number): Promise<void> {
  const [[payment], subscribers] = await Promise.all([runtime.payments(userId), runtime.subscribers()]);
  if (!payment) return;
  const name = subscribers.find((item) => item.telegramId === userId)?.name;
  await sendLog(telegram, runtime, 'subscription',
    `🤖 <b>${payment.isUpgrade ? 'Upgrade Registrado' : 'Assinatura Registrada'} pelo site (Mercado Pago)</b>\n\n👤 <b>Usuário:</b> ${mentionUser({ id: userId, firstName: name })}\n🆔 <b>ID:</b> ${runtime.userTag(userId)}\n`
    + `📦 <b>Plano:</b> ${esc(payment.planName ?? 'Clubinho')}\n📆 <b>Válida até:</b> ${formatDate(payment.endDate)}\n💰 <b>Valor pago:</b> ${formatMoney(payment.amount)}`,
    undefined, { outcome: 'applied', actorId: userId, targetId: userId, reference: payment.mpPaymentId ?? undefined });
}

/** Pagamento registrado no painel: avisa a pessoa e, se ela nunca abriu o bot, avisa a equipe. */
export async function notifyFromPanel({ telegraf: { telegram }, runtime }: RunningBot, userId: number, isFromSite = false): Promise<void> {
  const notice = await clubConfirmation(runtime, userId);
  if (isFromSite) await logSiteChoice(telegram, runtime, userId);
  if (!notice || await sendPrivate(telegram, userId, notice.html, notice.markup)) return;
  const person: TelegramUser = { id: userId, firstName: (await runtime.subscribers()).find((item) => item.telegramId === userId)?.name };
  await sendLog(telegram, runtime, 'subscription',
    `ℹ️ <b>Assinante sem aviso</b>\n\n👤 <b>Usuário:</b> ${mentionUser(person)}\n🆔 <b>ID:</b> ${runtime.userTag(userId)}\n\nO pagamento foi registrado, mas a pessoa nunca iniciou o bot ou o bloqueou, e não recebeu a confirmação nem o link do Clubinho.`,
    undefined, { outcome: 'failed', targetId: userId });
}
