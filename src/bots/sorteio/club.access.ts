import { BotRuntime } from '../../core/api/runtime';
import { removeClubAccess, TitleResult } from '../../core/telegram/clubTitle';

/** Só confirma na API quando nenhum grupo falhou: sem confirmação, a rotina diária tenta de novo. */
export async function revokeSubscription(runtime: BotRuntime, subscriptionId: number, telegramUserId: number): Promise<TitleResult> {
  const result = await removeClubAccess(telegramUserId);
  if (!result.failed.length) await runtime.ackSubscription(subscriptionId, 'access_revoked');
  return result;
}
