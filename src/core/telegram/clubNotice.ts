import type { Telegram } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import { BotRuntime } from '../api/runtime';
import { ClubRights, TelegramUser } from '../api/types';
import { activeBots, RunningBot } from '../running';
import { exclusiveGroups, fetchMember, isAbsent } from './clubTitle';
import { esc, formatDate, formatMoney, mentionUser, saoPauloNow } from './html';
import { sendLog } from './logs';
import { keyboard, sendPrivate, withRetry } from './message';

const DAY_MS = 86_400_000;
const INVITE_DAYS = 7;

export const daysLeft = (date: string): number => Math.round((Date.parse(date) - Date.parse(saoPauloNow().date)) / DAY_MS);
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** Os nomes repetem os da API (`BENEFIT_DESCRIPTIONS`), que os sites mostram sem emoji: mude os dois juntos. */
const BENEFITS: [keyof ClubRights['benefits'], string][] = [
  ['acoesPromocionais', '🎁 Sorteios especiais'], ['tagCustomizada', '🏷 Tag personalizada nos grupos'], ['bypassSlowMode', '⚡️ Sem espera no modo lento'],
  ['falarGrupoFechado', '🔓 Falar mesmo com o grupo fechado'], ['opinarDecisoes', '🗳 Opinar em decisões da comunidade'], ['votarBan', '🔨 Votar em banimentos'],
  ['publicarCombos', '🎨 Publicar combos no Elementário'],
];

type PlanRights = Pick<ClubRights, 'subscriptionId' | 'expiresAt' | 'cycleStart' | 'renewsAt' | 'benefits' | 'group' | 'channel' | 'cardQuota'>;

/** O que o plano da pessoa dá, uma linha por benefício. A lista dos sites (`planPerks`, na API) segue as mesmas regras: mude as duas juntas. */
export function benefitLines({ subscriptionId, expiresAt, cycleStart, renewsAt, benefits, group, channel, cardQuota }: PlanRights): string[] {
  const days = Math.round((Date.parse(renewsAt) - Date.parse(cycleStart)) / DAY_MS);
  // As cotas de um Super Admin sem assinatura são do mês; no último ciclo de uma assinatura não há o que renovar.
  const cycle = `${subscriptionId ? `a cada ${days} dias` : 'por mês'}${expiresAt && renewsAt > expiresAt ? '' : ` (renovam em ${formatDate(renewsAt)})`}`;
  return [
    ...(benefits.divulgacao && group.limit ? [`📢 ${plural(group.limit, 'divulgação', 'divulgações')} nos grupos ${cycle}`] : []),
    ...(benefits.divulgacao && channel.limit ? [`📰 ${plural(channel.limit, 'divulgação', 'divulgações')} no canal de notícias ${cycle}`] : []),
    ...BENEFITS.filter(([key]) => benefits[key]).map(([, label]) => label),
    ...(cardQuota ? [`🃏 ${plural(cardQuota, 'skin', 'skins')} do Clube por mês no FortCards`] : []),
  ];
}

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
          ? (await withRetry(() => telegram.createChatInviteLink(group.chatId, {
            name: `Clubinho ${userId}`, member_limit: 1, expire_date: Math.floor((Date.now() + INVITE_DAYS * DAY_MS) / 1000) }))).invite_link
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
    '', 'Use /assinatura para consultar a sua situação.',
  ].join('\n');
  return { html, markup: buttons.length ? keyboard(buttons.map((item) => [item])) : undefined };
}

/** No bot, quem registra a escolha do plano é o próprio botão; no site, a equipe fica sabendo por aqui. */
async function logSiteChoice(telegram: Telegram, runtime: BotRuntime, userId: number): Promise<void> {
  const [[payment], subscribers] = await Promise.all([runtime.payments(userId), runtime.subscribers()]);
  if (!payment) return;
  const name = subscribers.find((item) => item.telegramId === userId)?.name;
  await sendLog(telegram, runtime, 'subscription',
    `🤖 <b>${payment.isUpgrade ? 'Upgrade Registrado' : 'Assinatura Registrada'} pelo site (Mercado Pago)</b>\n\n👤 <b>Usuário:</b> ${mentionUser({ id: userId, firstName: name })}\n🆔 <b>ID:</b> <code>${userId}</code>\n`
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
    `ℹ️ <b>Assinante sem aviso</b>\n\n👤 <b>Usuário:</b> ${mentionUser(person)}\n🆔 <b>ID:</b> <code>${userId}</code>\n\nO pagamento foi registrado, mas a pessoa nunca iniciou o bot ou o bloqueou, e não recebeu a confirmação nem o link do Clubinho.`,
    undefined, { outcome: 'failed', targetId: userId });
}
