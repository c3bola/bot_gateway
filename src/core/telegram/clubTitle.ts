import { Telegram, TelegramError } from 'telegraf';
import type { ChatMember, ChatMemberAdministrator } from 'telegraf/types';
import { Community } from '../api/types';
import { esc } from './html';
import { sleep, withRetry } from './message';

export const CLUB_TITLE = 'clubinho';
export const MAX_TITLE = 16;

const STAFF_RIGHTS = ['can_delete_messages', 'can_restrict_members', 'can_promote_members', 'can_change_info', 'can_pin_messages'] as const;
const ABSENT_MEMBER = /user not found|member not found|participant_id_invalid|user_not_participant/i;

/** Consulta o membro no grupo. Devolve `null` só quando o Telegram confirma ausência; erros transitórios são relançados. */
async function fetchMember(telegram: Telegram, chatId: number, userId: number): Promise<ChatMember | null> {
  try {
    return await withRetry(() => telegram.getChatMember(chatId, userId));
  } catch (error) {
    if (error instanceof TelegramError && error.code === 400 && ABSENT_MEMBER.test(error.description)) return null;
    throw error;
  }
}

/** Assinantes são "administradores" só para ter título. Quem tem poder de moderação nunca é rebaixado por aqui. */
export const isClubAdmin = (member: ChatMember): member is ChatMemberAdministrator =>
  member.status === 'administrator' && member.can_be_edited && !STAFF_RIGHTS.some((right) => member[right]);

const rights = (canInvite: boolean) => ({
  can_manage_chat: false, can_post_messages: false, can_edit_messages: false, can_delete_messages: false, can_manage_video_chats: false,
  can_restrict_members: false, can_promote_members: false, can_change_info: false, can_pin_messages: false, can_invite_users: canInvite, is_anonymous: false,
});

export interface TitleResult { updated: string[]; failed: string[] }

export const titleSummary = ({ updated, failed }: TitleResult): string =>
  [...updated.map((name) => `✅ ${esc(name)}`), ...failed.map((name) => `❌ ${esc(name)}`)].join('\n') || '<i>Nenhum grupo onde eu possa alterar o título.</i>';

/** Aplica o título nos grupos em que a pessoa está, promovendo quem ainda não tem cargo. Com `keepStaff`, quem modera fica com o título que já tem. */
export async function applyTitle(telegram: Telegram, groups: Community[], userId: number, title: string, keepStaff = false): Promise<TitleResult> {
  const result: TitleResult = { updated: [], failed: [] };
  for (const group of groups) {
    let member: ChatMember | null;
    try {
      member = await fetchMember(telegram, group.chatId, userId);
    } catch {
      result.failed.push(group.name);
      continue;
    }
    if (!member || ['left', 'kicked', 'creator'].includes(member.status)) continue;
    if (member.status === 'administrator' && (keepStaff && !isClubAdmin(member) || member.custom_title === title)) continue;
    try {
      if (member.status !== 'administrator') await withRetry(() => telegram.promoteChatMember(group.chatId, userId, rights(true)));
      await withRetry(() => telegram.setChatAdministratorCustomTitle(group.chatId, userId, title));
      result.updated.push(group.name);
    } catch {
      result.failed.push(group.name);
    }
    await sleep(100);
  }
  return result;
}

/** Retira o título; no grupo exclusivo do Clubinho, retira também a pessoa. */
export async function removeClubAccess(telegram: Telegram, groups: Community[], userId: number): Promise<TitleResult> {
  const result: TitleResult = { updated: [], failed: [] };
  for (const group of groups) {
    let member: ChatMember | null;
    try {
      member = await fetchMember(telegram, group.chatId, userId);
    } catch {
      result.failed.push(group.name);
      continue;
    }
    if (!member || ['left', 'kicked', 'creator'].includes(member.status)) continue;
    const isTitled = isClubAdmin(member);
    if ((member.status === 'administrator' && !isTitled) || (!isTitled && !group.isVip)) continue;
    try {
      if (isTitled) await withRetry(() => telegram.promoteChatMember(group.chatId, userId, rights(false)));
      // Banir e liberar em seguida só remove: a pessoa pode voltar quando renovar.
      if (group.isVip) {
        await withRetry(() => telegram.banChatMember(group.chatId, userId));
        await withRetry(() => telegram.unbanChatMember(group.chatId, userId));
      }
      result.updated.push(group.name);
    } catch {
      result.failed.push(group.name);
    }
    await sleep(100);
  }
  return result;
}
