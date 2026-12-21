import { Telegram, TelegramError } from 'telegraf';
import type { ChatPermissions } from 'telegraf/types';
import { PermissionSet } from '../../core/api/types';
import { isTitleOnly } from '../../core/telegram/clubTitle';
import { withRetry } from '../../core/telegram/message';

export function toChatPermissions(set: PermissionSet): ChatPermissions {
  const media = set.sendMedia;
  return {
    can_send_messages: set.sendMessages, can_send_audios: media, can_send_documents: media, can_send_photos: media, can_send_videos: media,
    can_send_video_notes: media, can_send_voice_notes: media, can_send_polls: set.sendPolls, can_send_other_messages: set.sendStickers,
    can_add_web_page_previews: set.embedLinks, can_invite_users: set.addUsers, can_pin_messages: set.pinMessages, can_change_info: set.changeInfo,
  };
}

const all = (allowed: boolean): PermissionSet => ({
  sendMessages: allowed, sendMedia: allowed, sendStickers: allowed, sendPolls: allowed, embedLinks: allowed, addUsers: allowed, pinMessages: allowed, changeInfo: allowed,
});
export const SILENCED = all(false);

export const restrict = (telegram: Telegram, chatId: number, userId: number, set: PermissionSet, until?: string | null): Promise<unknown> =>
  withRetry(() => telegram.restrictChatMember(chatId, userId, {
    permissions: toChatPermissions(set), use_independent_chat_permissions: true, until_date: until ? Math.floor(Date.parse(until) / 1000) : undefined,
  }));

/** Retira a restrição individual. A pessoa passa a seguir as permissões do próprio grupo. */
export const release = (telegram: Telegram, chatId: number, userId: number): Promise<unknown> => restrict(telegram, chatId, userId, all(true));

export const isMember = (status: string): boolean => ['member', 'administrator', 'creator', 'restricted'].includes(status);
export const isChatAdmin = (status: string): boolean => status === 'administrator' || status === 'creator';

/** Quem só tem o título do Clubinho conta como membro. `unknown` quando o Telegram não respondeu: não é o mesmo que a pessoa ter saído. */
export async function memberStatus(telegram: Telegram, chatId: number, userId: number): Promise<string> {
  return withRetry(() => telegram.getChatMember(chatId, userId)).then(
    (member) => member.status === 'restricted' && !member.is_member ? 'left' : isTitleOnly(member) ? 'member' : member.status,
    (error) => error instanceof TelegramError && (error.code === 400 || error.code === 403) ? 'left' : 'unknown');
}
