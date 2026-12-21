import { Telegram, TelegramError } from 'telegraf';
import type { ChatMember, ChatMemberAdministrator } from 'telegraf/types';
import { Community, Subscriber } from '../api/types';
import { activeBots, RunningBot } from '../running';
import { esc } from './html';
import { sleep, withRetry } from './message';

export const CLUB_TITLE = 'clubinho';
export const MAX_TITLE = 16;

const STAFF_RIGHTS = [
  'can_delete_messages', 'can_restrict_members', 'can_promote_members', 'can_change_info', 'can_pin_messages', 'can_manage_topics', 'can_manage_video_chats',
] as const;
const ABSENT_MEMBER = /user not found|member not found|participant_id_invalid|user_not_participant/i;
const PAUSE_MS = 60;

/** Consulta o membro no grupo. Devolve `null` só quando o Telegram confirma ausência; erros transitórios são relançados. */
async function fetchMember(telegram: Telegram, chatId: number, userId: number): Promise<ChatMember | null> {
  try {
    return await withRetry(() => telegram.getChatMember(chatId, userId));
  } catch (error) {
    if (error instanceof TelegramError && error.code === 400 && ABSENT_MEMBER.test(error.description)) return null;
    throw error;
  }
}

/** Assinantes são "administradores" só para falar com o grupo fechado e ter título. Sem poder de moderação, contam como membros. */
export const isTitleOnly = (member: ChatMember): member is ChatMemberAdministrator =>
  member.status === 'administrator' && !STAFF_RIGHTS.some((right) => member[right]);

const isAbsent = (member: ChatMember | null): boolean => !member || member.status === 'left' || member.status === 'kicked' || (member.status === 'restricted' && !member.is_member);

const rights = (isPromoted: boolean) => ({
  can_manage_chat: false, can_post_messages: false, can_edit_messages: false, can_delete_messages: false, can_manage_video_chats: false,
  can_restrict_members: false, can_promote_members: false, can_change_info: false, can_pin_messages: false, can_invite_users: isPromoted, is_anonymous: false,
});

export interface TitleResult { updated: string[]; failed: string[] }

export const titleSummary = ({ updated, failed }: TitleResult): string =>
  [...updated.map((name) => `✅ ${esc(name)}`), ...failed.map((name) => `❌ ${esc(name)}`)].join('\n') || '<i>Nenhum grupo onde eu precise alterar o título.</i>';

interface ClubGroup { group: Community; moderator: RunningBot }

/** Grupos abertos e o moderador de cada um: só ele promove. No grupo exclusivo todos já são assinantes. */
async function moderatedGroups(): Promise<ClubGroup[]> {
  const groups = new Map<number, ClubGroup>();
  for (const moderator of activeBots().filter((bot) => bot.kind === 'guardaoi')) {
    for (const group of await moderator.runtime.groups()) if (!group.isVip && !groups.has(group.chatId)) groups.set(group.chatId, { group, moderator });
  }
  return [...groups.values()];
}

async function exclusiveGroups(): Promise<Community[]> {
  const groups = new Map<number, Community>();
  for (const bot of activeBots()) for (const group of await bot.runtime.communities()) if (group.isVip && group.type !== 'channel') groups.set(group.chatId, group);
  return [...groups.values()];
}

/**
 * Tira o cargo do Clubinho num grupo, para a pessoa poder ser punida ou promovida por outro bot. Só quem promoveu consegue. Verdadeiro
 * quando ela termina sem cargo; quem modera de verdade nunca é tocado.
 */
export async function demoteIn(telegram: Telegram, chatId: number, userId: number): Promise<boolean> {
  const member = await fetchMember(telegram, chatId, userId);
  if (!member || member.status !== 'administrator') return true;
  if (!isTitleOnly(member)) return false;
  for (const client of [telegram, ...activeBots().map((bot) => bot.telegraf.telegram).filter((item) => item.token !== telegram.token)]) {
    // Um bot que não está no grupo responde com erro; o próximo tenta.
    const seen = client === telegram ? member : await fetchMember(client, chatId, userId).catch(() => null);
    if (!seen || !isTitleOnly(seen) || !seen.can_be_edited) continue;
    if (await withRetry(() => client.promoteChatMember(chatId, userId, rights(false))).then(() => true, () => false)) return true;
  }
  return false;
}

/** Quem está em dia, sem punição e com o direito de falar com o grupo fechado. O título próprio é outro benefício. */
export function clubTitleOf(subscriber: Subscriber | undefined): string | null {
  if (!subscriber || subscriber.status === 'Inativo' || subscriber.isSuspended || !subscriber.benefits.falarGrupoFechado) return null;
  return (subscriber.benefits.tagCustomizada && subscriber.customTag) || CLUB_TITLE;
}

/** Deixa o cargo da pessoa igual aos direitos dela em um grupo. Devolve falso quando não havia o que mudar. */
async function applyIn({ group, moderator }: ClubGroup, userId: number, title: string | null): Promise<boolean> {
  const { telegram } = moderator.telegraf;
  const { chatId } = group;
  const member = await fetchMember(telegram, chatId, userId);
  if (!member || isAbsent(member) || member.status === 'creator') return false;
  if (member.status === 'administrator') {
    if (!isTitleOnly(member)) return false;
    if (title && member.can_be_edited) {
      if (member.custom_title === title) return false;
      await withRetry(() => telegram.setChatAdministratorCustomTitle(chatId, userId, title));
      return true;
    }
    // Promovido por outro bot: ele precisa sair antes, ou o moderador não consegue punir a pessoa.
    if (!await demoteIn(telegram, chatId, userId)) throw new Error('O cargo foi dado por outra conta.');
  }
  if (!title) return member.status === 'administrator';
  // Quem está silenciado não ganha voz com a promoção.
  if (member.status === 'restricted' && !member.can_send_messages) return false;
  await withRetry(() => telegram.promoteChatMember(chatId, userId, rights(true)));
  await withRetry(() => telegram.setChatAdministratorCustomTitle(chatId, userId, title));
  return true;
}

async function applyEverywhere(userId: number, title: string | null, groups?: ClubGroup[]): Promise<TitleResult> {
  const result: TitleResult = { updated: [], failed: [] };
  for (const item of groups ?? await moderatedGroups()) {
    await applyIn(item, userId, title).then((changed) => { if (changed) result.updated.push(item.group.name); }, (error) => {
      console.warn(`[Clubinho] Cargo de ${userId} não atualizado em ${item.group.name}:`, error instanceof Error ? error.message : error);
      result.failed.push(item.group.name);
    });
    await sleep(PAUSE_MS);
  }
  return result;
}

/** Assinaturas são da comunidade: qualquer bot em operação lê a mesma lista. */
const subscribers = async (): Promise<Subscriber[]> => (await activeBots()[0]?.runtime.subscribers()) ?? [];

/** Promove, corrige o título ou despromove, conforme a assinatura e as punições de agora. */
export async function syncClubMember(userId: number): Promise<TitleResult> {
  return applyEverywhere(userId, clubTitleOf((await subscribers()).find((item) => item.telegramId === userId)));
}

/** Versão barata de `syncClubMember` para entradas e liberações: quem não assina não gera consulta ao Telegram. */
export async function restoreClubMember(userId: number): Promise<void> {
  const rights = await activeBots()[0]?.runtime.clubRights(userId);
  if (rights?.benefits.falarGrupoFechado) await syncClubMember(userId);
}

/** Retira o cargo; no grupo exclusivo do Clubinho, retira também a pessoa. */
export async function removeClubAccess(userId: number): Promise<TitleResult> {
  const result = await applyEverywhere(userId, null);
  for (const group of await exclusiveGroups()) {
    // Banir e liberar em seguida só remove: a pessoa pode voltar quando renovar.
    let outcome: 'absent' | 'removed' | 'failed' = 'failed';
    for (const { telegraf: { telegram }, runtime } of activeBots()) {
      if (outcome !== 'failed' || !(await runtime.communities()).some((item) => item.chatId === group.chatId)) continue;
      outcome = await (async () => {
        const member = await fetchMember(telegram, group.chatId, userId);
        if (isAbsent(member) || member!.status === 'creator' || (member!.status === 'administrator' && !isTitleOnly(member!))) return 'absent' as const;
        await demoteIn(telegram, group.chatId, userId);
        await withRetry(() => telegram.banChatMember(group.chatId, userId));
        await withRetry(() => telegram.unbanChatMember(group.chatId, userId));
        return 'removed' as const;
      })().catch(() => 'failed' as const);
    }
    if (outcome === 'removed') result.updated.push(group.name);
    if (outcome === 'failed') result.failed.push(group.name);
  }
  return result;
}

/**
 * Troca de moderador: os outros bots despromovem quem promoveram e o moderador atual promove de novo, com os mesmos direitos. Sem
 * moderador, ninguém fica promovido por bot.
 */
export async function syncClubGroup(chatId: number): Promise<TitleResult> {
  const target = (await moderatedGroups()).find((item) => item.group.chatId === chatId);
  const others = activeBots().filter((bot) => bot.id !== target?.moderator.id);
  for (const { telegraf: { telegram } } of others) {
    const admins = await withRetry(() => telegram.getChatAdministrators(chatId)).catch(() => []);
    for (const admin of admins) {
      if (!isTitleOnly(admin) || !admin.can_be_edited || admin.user.is_bot) continue;
      await withRetry(() => telegram.promoteChatMember(chatId, admin.user.id, rights(false)))
        .catch((error) => console.warn(`[Clubinho] ${admin.user.id} não foi despromovido em ${chatId}:`, error instanceof Error ? error.message : error));
      await sleep(PAUSE_MS);
    }
  }
  const total: TitleResult = { updated: [], failed: [] };
  if (!target) return total;
  for (const subscriber of await subscribers()) {
    const title = clubTitleOf(subscriber);
    if (!title || !subscriber.telegramId) continue;
    const { updated, failed } = await applyEverywhere(subscriber.telegramId, title, [target]);
    if (updated.length) total.updated.push(subscriber.name);
    if (failed.length) total.failed.push(subscriber.name);
  }
  return total;
}

/** Confere o cargo de todos os assinantes, inclusive quem deixou de ser. Tirar do grupo exclusivo é só da rotina de vencimento e do painel. */
export async function syncAllClub({ removeFormer = false } = {}): Promise<{ promoted: number; revoked: number; failed: number }> {
  const totals = { promoted: 0, revoked: 0, failed: 0 };
  const groups = await moderatedGroups();
  for (const subscriber of await subscribers()) {
    if (!subscriber.telegramId) continue;
    const title = clubTitleOf(subscriber);
    const isFormer = subscriber.status === 'Inativo';
    const result = isFormer && removeFormer ? await removeClubAccess(subscriber.telegramId) : await applyEverywhere(subscriber.telegramId, title, groups);
    if (result.failed.length) totals.failed++;
    else if (title) totals.promoted++;
    else totals.revoked++;
  }
  return totals;
}
