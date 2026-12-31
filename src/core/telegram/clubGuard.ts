import type { ChatMember } from 'telegraf/types';
import { BotRuntime } from '../api/runtime';
import { Community, TelegramUser } from '../api/types';
import { activeBots, RunningBot } from '../running';
import { forgetClubInvite } from './clubNotice';
import { fetchMember, isAbsent, isTitleOnly, removeFromGroup } from './clubTitle';
import { esc, mentionUser } from './html';
import { sendLog } from './logs';
import { button, keyboard, sendPrivate } from './message';

/** Sem resposta da API ninguém é retirado: a conferência é refeita depois destes intervalos. */
const RETRY_MINUTES = [1, 5, 20];
/** A mesma entrada chega por mais de um bot e por mais de um aviso do Telegram: só o primeiro age. */
const checking = new Set<string>();

const isInside = (member: ChatMember): boolean => !isAbsent(member);
/** Entrou agora, e não só mudou de cargo ou de restrição. */
export const hasJoined = (before: ChatMember, after: ChatMember): boolean => !isInside(before) && isInside(after) && !after.user.is_bot;

/** Fica quem tem a assinatura ativa, mesmo punido, e quem é da equipe: papel no bot ou administrador do grupo com poderes. */
async function mayStay(runtime: BotRuntime, group: Community, userId: number): Promise<boolean> {
  if (await runtime.clubRights(userId)) return true;
  for (const bot of activeBots()) if (await bot.runtime.role(userId, group.id)) return true;
  for (const { telegraf: { telegram }, runtime: other } of activeBots()) {
    if (!(await other.communities()).some((item) => item.chatId === group.chatId)) continue;
    const member = await fetchMember(telegram, group.chatId, userId).catch(() => null);
    if (member) return member.status === 'creator' || (member.status === 'administrator' && !isTitleOnly(member));
  }
  return false;
}

/** O bot do Clubinho é quem avisa: é nele que a pessoa assina. */
const clubBot = (): RunningBot | undefined =>
  activeBots().filter((bot) => bot.kind === 'sorteio').sort((a, b) => Number(a.runtime.isCopy) - Number(b.runtime.isCopy))[0];

async function removeVisitor(group: Community, user: TelegramUser): Promise<void> {
  const key = `${group.chatId}:${user.id}`;
  if (checking.has(key)) return;
  checking.add(key);
  try {
    const outcome = await removeFromGroup(group.chatId, user.id);
    if (outcome === 'absent') return;
    const bot = clubBot() ?? activeBots()[0];
    const { telegraf: { telegram }, runtime } = bot;
    const person = `👤 <b>Usuário:</b> ${mentionUser(user)}\n🆔 <b>ID:</b> <code>${user.id}</code>\n💬 <b>Grupo:</b> ${esc(group.name)}`;
    const details = { chatId: group.chatId, targetId: user.id };
    if (outcome === 'failed') {
      await sendLog(telegram, runtime, 'subscription', `⚠️ <b>Entrou no grupo do Clubinho sem assinatura ativa</b>\n\n${person}\n\nNão consegui retirar a pessoa. Confira se o bot é administrador do grupo e pode banir usuários.`,
        undefined, { ...details, outcome: 'failed' });
      return;
    }
    const notified = bot.kind === 'sorteio' && await sendPrivate(telegram, user.id,
      `⭐ <b>${esc(group.name)}</b> é só para quem está com a assinatura do Clubinho ativa, por isso retirei você do grupo.\n\nAssinando, você recebe aqui um novo convite. Você não foi banido.`,
      keyboard([[button('⭐ Assinar o Clubinho', 'club_pix')], [button('✅ Já paguei', 'mp_reg_start')]]));
    await sendLog(telegram, runtime, 'subscription', `🚪 <b>Retirado do grupo do Clubinho: sem assinatura ativa</b>\n\n${person}\n📩 <b>Avisado no privado:</b> ${notified ? 'sim' : 'não, a pessoa nunca iniciou o bot'}`,
      undefined, { ...details, outcome: 'applied' });
  } finally {
    checking.delete(key);
  }
}

/** Falso quando a pessoa não pode ficar: ela já está sendo retirada, e não deve receber as boas-vindas. */
export async function guardClubEntry(runtime: BotRuntime, group: Community | undefined, user: TelegramUser, attempt = 0): Promise<boolean> {
  if (!group?.isVip || group.type === 'channel') return true;
  let isAllowed: boolean;
  try {
    isAllowed = await mayStay(runtime, group, user.id);
  } catch (error) {
    console.warn(`[Clubinho] Entrada de ${user.id} em ${group.name} não conferida:`, error instanceof Error ? error.message : error);
    const minutes = RETRY_MINUTES[attempt];
    if (minutes) setTimeout(() => { void guardClubEntry(runtime, group, user, attempt + 1).catch((failure) => console.error('[Clubinho] Conferência de entrada:', failure)); }, minutes * 60_000).unref();
    return true;
  }
  if (isAllowed) {
    // O convite serve para uma entrada: o /plano faz outro, se um dia precisar.
    await forgetClubInvite(group.chatId, user.id);
    return true;
  }
  await removeVisitor(group, user);
  return false;
}
