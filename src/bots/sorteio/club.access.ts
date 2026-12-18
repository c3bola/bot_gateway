import { Telegram } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Subscriber } from '../../core/api/types';
import { applyTitle, CLUB_TITLE, removeClubAccess, TitleResult } from '../../core/telegram/clubTitle';

/** O título do Clubinho vale nos grupos abertos; no grupo exclusivo todos são assinantes. */
const openGroups = async (runtime: BotRuntime) => (await runtime.groups()).filter((group) => !group.isVip);

export async function grantClubAccess(telegram: Telegram, runtime: BotRuntime, { telegramId, customTag }: Subscriber): Promise<TitleResult> {
  return applyTitle(telegram, await openGroups(runtime), telegramId!, customTag ?? CLUB_TITLE, true);
}

export async function setClubTitle(telegram: Telegram, runtime: BotRuntime, userId: number, title: string): Promise<TitleResult> {
  return applyTitle(telegram, await openGroups(runtime), userId, title);
}

/** Retira o título e tira a pessoa do grupo exclusivo. */
export async function revokeClubAccess(telegram: Telegram, runtime: BotRuntime, telegramUserId: number): Promise<TitleResult> {
  return removeClubAccess(telegram, await runtime.groups(), telegramUserId);
}

/** Só confirma na API quando nenhum grupo falhou: sem confirmação, a rotina diária tenta de novo. */
export async function revokeSubscription(telegram: Telegram, runtime: BotRuntime, subscriptionId: number, telegramUserId: number): Promise<TitleResult> {
  const result = await revokeClubAccess(telegram, runtime, telegramUserId);
  if (!result.failed.length) await runtime.ackSubscription(subscriptionId, 'access_revoked');
  return result;
}

/** Retira só o título, sem tirar ninguém do grupo exclusivo. */
export async function revokeTitle(telegram: Telegram, runtime: BotRuntime, userId: number): Promise<TitleResult> {
  return removeClubAccess(telegram, await openGroups(runtime), userId);
}

/** Sincroniza em lote todos os assinantes do Clubinho no Telegram (promove ativos, revoga inativos). */
export async function syncAllSubscriptions(telegram: Telegram, runtime: BotRuntime): Promise<{ promoted: number; revoked: number; failed: number }> {
  const subscribers = await runtime.subscribers();
  let promoted = 0;
  let revoked = 0;
  let failed = 0;
  for (const sub of subscribers) {
    if (!sub.telegramId) continue;
    try {
      if (sub.status === 'Ativo' || sub.status === 'Expirando') {
        const result = await grantClubAccess(telegram, runtime, sub);
        if (result.failed.length) failed++;
        else promoted++;
      } else {
        const result = await revokeClubAccess(telegram, runtime, sub.telegramId);
        if (result.failed.length) failed++;
        else revoked++;
      }
    } catch {
      failed++;
    }
  }
  return { promoted, revoked, failed };
}
