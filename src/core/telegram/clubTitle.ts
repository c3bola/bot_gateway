import { Telegram, TelegramError } from 'telegraf';
import type { ChatMember, ChatMemberAdministrator } from 'telegraf/types';
import { Community, TitleHolder } from '../api/types';
import { activeBots, RunningBot } from '../running';
import { esc } from './html';
import { sleep, withRetry } from './message';

export const CLUB_TITLE = 'clubinho';
export const MAX_TITLE = 16;

const STAFF_RIGHTS = [
  'can_delete_messages', 'can_restrict_members', 'can_promote_members', 'can_change_info', 'can_pin_messages', 'can_manage_topics', 'can_manage_video_chats',
  // Só existem em canais: quem publica não está ali por causa do título.
  'can_post_messages', 'can_edit_messages',
] as const;
const ABSENT_MEMBER = /user not found|member not found|participant_id_invalid|user_not_participant/i;
const PAUSE_MS = 60;

/** Consulta o membro no grupo. Devolve `null` só quando o Telegram confirma ausência; erros transitórios são relançados. */
export async function fetchMember(telegram: Telegram, chatId: number, userId: number): Promise<ChatMember | null> {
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

export const isAbsent = (member: ChatMember | null): boolean => !member || member.status === 'left' || member.status === 'kicked' || (member.status === 'restricted' && !member.is_member);

const rights = (isPromoted: boolean) => ({
  can_manage_chat: false, can_post_messages: false, can_edit_messages: false, can_delete_messages: false, can_manage_video_chats: false,
  can_restrict_members: false, can_promote_members: false, can_change_info: false, can_pin_messages: false, can_invite_users: isPromoted, is_anonymous: false,
});

/** `kept` são os grupos em que a tag não saiu. Ela não dá nenhum direito, então não trava o fim da assinatura, mas a equipe é avisada. */
export interface TitleResult { updated: string[]; failed: string[]; kept: string[] }
class TagKept extends Error {}

export const titleSummary = ({ updated, failed, kept }: TitleResult): string =>
  [...updated.map((name) => `✅ ${esc(name)}`), ...kept.map((name) => `⚠️ ${esc(name)}: não consegui retirar a tag. Confira se posso editar tags de membros.`), ...failed.map((name) => `❌ ${esc(name)}`)].join('\n') || '<i>Nenhum grupo onde eu precise alterar o título.</i>';

interface ClubGroup { group: Community; moderator: RunningBot }

/**
 * Em grupo com tópicos a pessoa recebe só a tag de membro, sem cargo. Nos demais, o cargo sem poderes é o que deixa falar com o grupo
 * fechado. `groups()` já exclui canais e grupos da equipe (logs e atendimento): ali o Clubinho não promove ninguém.
 */
const usesTag = (group: Community): boolean => group.isForum;

/** Tag de membro comum (`setChatMemberTag`), que a versão instalada do Telegraf ainda não conhece. Texto vazio retira. */
const setTag = (telegram: Telegram, chatId: number, userId: number, tag: string): Promise<unknown> =>
  withRetry(() => (telegram.callApi as (method: string, payload: object) => Promise<unknown>).call(telegram, 'setChatMemberTag', { chat_id: chatId, user_id: userId, tag }));

/** Grupos moderados e o moderador de cada um: só ele promove. No grupo exclusivo todos já são assinantes: lá só existe a tag, se houver tópicos. */
async function moderatedGroups(): Promise<ClubGroup[]> {
  const groups = new Map<number, ClubGroup>();
  for (const moderator of activeBots().filter((bot) => bot.kind === 'guardaoi')) {
    for (const group of await moderator.runtime.groups()) if ((!group.isVip || usesTag(group)) && !groups.has(group.chatId)) groups.set(group.chatId, { group, moderator });
  }
  return [...groups.values()];
}

export async function exclusiveGroups(): Promise<Community[]> {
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
export function clubTitleOf(subscriber: TitleHolder | undefined): string | null {
  if (!subscriber || subscriber.status === 'Inativo' || subscriber.isSuspended || !subscriber.benefits.falarGrupoFechado) return null;
  return (subscriber.benefits.tagCustomizada && subscriber.customTag) || CLUB_TITLE;
}

/** Títulos que foram dados pelo Clubinho. Uma tag que a própria pessoa escolheu não é nossa para apagar. */
const titlesOf = (subscriber: TitleHolder | undefined): string[] => [CLUB_TITLE, ...(subscriber?.customTag ? [subscriber.customTag] : [])];
const isOurs = (tag: string, known: string[]): boolean => known.some((item) => item.trim().toLowerCase() === tag.trim().toLowerCase());

/**
 * Retira a tag dada pelo Clubinho, se ela ainda estiver lá. Quem perde o cargo pode continuar com o título dele como tag de membro, por
 * isso vale em qualquer grupo. `held` é o título que a pessoa tinha no cargo. O que falhar é tentado de novo na rotina diária.
 */
async function clearTag({ group, moderator }: ClubGroup, userId: number, known: string[], held?: string): Promise<boolean> {
  const { telegram } = moderator.telegraf;
  const member = await fetchMember(telegram, group.chatId, userId);
  if (!member || isAbsent(member) || member.status === 'creator' || member.status === 'administrator') return false;
  const tag = (member as { tag?: string }).tag;
  if (!tag || !isOurs(tag, held ? [...known, held] : known)) return false;
  await setTag(telegram, group.chatId, userId, '').catch((error) => { throw new TagKept(error instanceof Error ? error.message : String(error)); });
  return true;
}

async function applyTag({ group, moderator }: ClubGroup, userId: number, title: string | null, known: string[]): Promise<boolean> {
  const { telegram } = moderator.telegraf;
  const { chatId } = group;
  const member = await fetchMember(telegram, chatId, userId);
  if (!member || isAbsent(member) || member.status === 'creator') return false;
  const isPromoted = member.status === 'administrator';
  const held = member.status === 'administrator' ? member.custom_title : undefined;
  if (isPromoted) {
    if (!isTitleOnly(member)) return false;
    if (!await demoteIn(telegram, chatId, userId)) throw new Error('O cargo foi dado por outra conta.');
  }
  if (!title) return await clearTag({ group, moderator }, userId, known, held) || isPromoted;
  if (((member as { tag?: string }).tag ?? '') === title) return isPromoted;
  await setTag(telegram, chatId, userId, title);
  return true;
}

/** Deixa o cargo da pessoa igual aos direitos dela em um grupo. Devolve falso quando não havia o que mudar. */
async function applyIn(club: ClubGroup, userId: number, title: string | null, known: string[]): Promise<boolean> {
  if (usesTag(club.group)) return applyTag(club, userId, title, known);
  const { group, moderator } = club;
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
  if (!title) return await clearTag(club, userId, known, member.status === 'administrator' ? member.custom_title : undefined) || member.status === 'administrator';
  // Quem está silenciado não ganha voz com a promoção.
  if (member.status === 'restricted' && !member.can_send_messages) return false;
  await withRetry(() => telegram.promoteChatMember(chatId, userId, rights(true)));
  await withRetry(() => telegram.setChatAdministratorCustomTitle(chatId, userId, title));
  return true;
}

async function applyEverywhere(userId: number, title: string | null, known: string[], groups?: ClubGroup[]): Promise<TitleResult> {
  const result: TitleResult = { updated: [], failed: [], kept: [] };
  for (const item of groups ?? await moderatedGroups()) {
    await applyIn(item, userId, title, known).then((changed) => { if (changed) result.updated.push(item.group.name); }, (error) => {
      console.warn(`[Clubinho] Cargo de ${userId} não atualizado em ${item.group.name}:`, error instanceof Error ? error.message : error);
      (error instanceof TagKept ? result.kept : result.failed).push(item.group.name);
    });
    await sleep(PAUSE_MS);
  }
  return result;
}

/** Assinaturas são da comunidade: qualquer bot em operação lê a mesma lista. Os Super Admins vêm junto, com ou sem assinatura. */
export const titleHolders = async (): Promise<TitleHolder[]> => (await activeBots()[0]?.runtime.titleHolders()) ?? [];

/** Promove, corrige o título ou despromove, conforme a assinatura e as punições de agora. */
export async function syncClubMember(userId: number): Promise<TitleResult> {
  const subscriber = (await titleHolders()).find((item) => item.telegramId === userId);
  return applyEverywhere(userId, clubTitleOf(subscriber), titlesOf(subscriber));
}

/** Versão barata de `syncClubMember` para entradas e liberações: quem não assina não gera consulta ao Telegram. */
export async function restoreClubMember(userId: number): Promise<void> {
  const rights = await activeBots()[0]?.runtime.clubRights(userId);
  if (rights?.benefits.falarGrupoFechado) await syncClubMember(userId);
}

/** Tira a pessoa do grupo sem bani-la: ela pode voltar quando assinar. Quem modera de verdade nunca é tocado e conta como `admin`. */
export async function removeFromGroup(chatId: number, userId: number): Promise<'absent' | 'admin' | 'removed' | 'failed'> {
  for (const { telegraf: { telegram }, runtime } of activeBots()) {
    if (!(await runtime.communities()).some((item) => item.chatId === chatId)) continue;
    try {
      const member = await fetchMember(telegram, chatId, userId);
      if (isAbsent(member)) return 'absent';
      if (member!.status === 'creator' || (member!.status === 'administrator' && !isTitleOnly(member!))) return 'admin';
      await demoteIn(telegram, chatId, userId);
      await withRetry(() => telegram.banChatMember(chatId, userId));
      await withRetry(() => telegram.unbanChatMember(chatId, userId));
      return 'removed';
    } catch (error) {
      console.warn(`[Clubinho] ${runtime.botId} não retirou ${userId} de ${chatId}:`, error instanceof Error ? error.message : error);
    }
  }
  return 'failed';
}

/** Retira o cargo; no grupo exclusivo do Clubinho, retira também a pessoa. */
export async function removeClubAccess(userId: number): Promise<TitleResult> {
  const holder = (await titleHolders()).find((item) => item.telegramId === userId);
  // A assinatura de um Super Admin pode terminar, mas os benefícios dele não vêm dela.
  if (holder?.isOwner) return applyEverywhere(userId, clubTitleOf(holder), titlesOf(holder));
  const result = await applyEverywhere(userId, null, titlesOf(holder));
  for (const group of await exclusiveGroups()) {
    const outcome = await removeFromGroup(group.chatId, userId);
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
  const total: TitleResult = { updated: [], failed: [], kept: [] };
  if (!target) return total;
  for (const subscriber of await titleHolders()) {
    const title = clubTitleOf(subscriber);
    if (!title || !subscriber.telegramId) continue;
    const { updated, failed } = await applyEverywhere(subscriber.telegramId, title, titlesOf(subscriber), [target]);
    if (updated.length) total.updated.push(subscriber.name);
    if (failed.length) total.failed.push(subscriber.name);
  }
  return total;
}

/**
 * No grupo de logs e nos canais, só Super Admins ficam como administradores. Aqui saem apenas os cargos sem poder dados pelo Clubinho;
 * quem recebeu poderes de alguém da equipe nunca é tocado.
 */
async function clearStaffChats(): Promise<void> {
  const chats = new Map<number, RunningBot>();
  for (const bot of activeBots()) {
    const logs = (await bot.runtime.channels()).filter((channel) => /^log(:|$)/.test(channel.purpose)).map((channel) => channel.chatId);
    const channels = (await bot.runtime.communities()).filter((group) => group.type === 'channel').map((group) => group.chatId);
    for (const chatId of [...logs, ...channels]) if (!chats.has(chatId)) chats.set(chatId, bot);
  }
  for (const [chatId, { telegraf: { telegram }, runtime }] of chats) {
    const admins = await withRetry(() => telegram.getChatAdministrators(chatId)).catch(() => []);
    for (const { status, user } of admins.filter((admin) => isTitleOnly(admin) && !admin.user.is_bot)) {
      if (status === 'creator' || await runtime.role(user.id) === 'owner') continue;
      if (!await demoteIn(telegram, chatId, user.id).catch(() => false)) console.warn(`[Clubinho] ${user.id} continua com cargo em ${chatId}: foi dado por outra conta.`);
      await sleep(PAUSE_MS);
    }
  }
}

/** Confere o cargo de todos os assinantes, inclusive quem deixou de ser. Tirar do grupo exclusivo é só da rotina de vencimento e do painel. */
export async function syncAllClub({ removeFormer = false } = {}): Promise<{ promoted: number; revoked: number; failed: number }> {
  const totals = { promoted: 0, revoked: 0, failed: 0 };
  await clearStaffChats();
  const groups = await moderatedGroups();
  for (const subscriber of await titleHolders()) {
    if (!subscriber.telegramId) continue;
    const title = clubTitleOf(subscriber);
    const isFormer = subscriber.status === 'Inativo';
    const result = isFormer && removeFormer ? await removeClubAccess(subscriber.telegramId) : await applyEverywhere(subscriber.telegramId, title, titlesOf(subscriber), groups);
    if (result.failed.length) totals.failed++;
    else if (title) totals.promoted++;
    else totals.revoked++;
  }
  return totals;
}
