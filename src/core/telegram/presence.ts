import { Telegram, TelegramError } from 'telegraf';
import type { ChatMember } from 'telegraf/types';
import { ApiError } from '../api/client';
import { BotRuntime } from '../api/runtime';
import { MembershipReport, PresenceReport } from '../api/types';
import { every, Schedule } from '../jobs/schedule';
import { sleep, withRetry } from './message';

export interface PresenceSummary { checked: number; present: number; absent: number; failed: number }

const SIX_HOURS = 6 * 3600;
/** Espaço entre consultas, para a conferência nunca disputar o limite do Telegram com as respostas. */
const PAUSE_MS = 60;
const MEMBERSHIP_BATCH = 50;

/** `restricted` também é usado para quem já saiu com uma restrição pendente. */
export const isInChat = (member: ChatMember): boolean =>
  !['left', 'kicked'].includes(member.status) && !(member.status === 'restricted' && !member.is_member);

/** O Telegram responde 403 quando o bot não está mais no chat. Qualquer outra falha não prova nada. */
export const isRemoved = (error: unknown): boolean => error instanceof TelegramError
  && error.code === 403 && /kicked|not a member|blocked/i.test(error.description);

export const describeMember = (member: ChatMember): Pick<PresenceReport, 'presence' | 'botStatus' | 'rights'> => ({
  presence: isInChat(member) ? 'present' : 'absent',
  botStatus: member.status,
  rights: Object.fromEntries(Object.entries(member).filter((entry): entry is [string, boolean] => entry[0].startsWith('can_') && typeof entry[1] === 'boolean')),
});

const botUserId = (telegram: Telegram): number => Number(telegram.token.split(':')[0]);

/** Um grupo que a API ainda não conhece não tem presença para atualizar. */
export async function reportPresence(runtime: BotRuntime, chatId: number, report: PresenceReport): Promise<void> {
  await runtime.reportPresence(chatId, report).catch((error) => {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  });
}

async function checkChat(telegram: Telegram, runtime: BotRuntime, chatId: number): Promise<'present' | 'absent' | 'failed'> {
  const at = new Date().toISOString();
  try {
    const member = await withRetry(() => telegram.getChatMember(chatId, botUserId(telegram)));
    const report = describeMember(member);
    const memberCount = report.presence === 'present' ? await withRetry(() => telegram.getChatMembersCount(chatId)).catch(() => null) : null;
    await reportPresence(runtime, chatId, { source: 'check', at, ...report, memberCount });
    return report.presence!;
  } catch (error) {
    if (isRemoved(error)) {
      await reportPresence(runtime, chatId, { source: 'check', at, presence: 'absent', botStatus: 'kicked' });
      return 'absent';
    }
    if (error instanceof ApiError) throw error;
    await reportPresence(runtime, chatId, { source: 'check', at, error: (error instanceof Error ? error.message : String(error)).slice(0, 300) });
    return 'failed';
  }
}

/** Confere no Telegram em quais grupos o bot está. Só consulta: não envia nada nem muda a decisão do operador. */
export async function reconcilePresence(telegram: Telegram, runtime: BotRuntime, chatId?: number): Promise<PresenceSummary> {
  const chats = chatId === undefined ? (await runtime.knownChats()).map((chat) => chat.chatId) : [chatId];
  const summary: PresenceSummary = { checked: 0, present: 0, absent: 0, failed: 0 };
  for (const id of chats) {
    if (summary.checked) await sleep(PAUSE_MS);
    summary.checked++;
    summary[await checkChat(telegram, runtime, id)]++;
  }
  await runtime.forgetCommunities();
  return summary;
}

/** Confere quem ainda está em cada grupo, aproveitando para atualizar o nome. Na dúvida, o vínculo não muda. */
export async function verifyMemberships(telegram: Telegram, runtime: BotRuntime, limit = MEMBERSHIP_BATCH): Promise<number> {
  const items: MembershipReport[] = [];
  for (const { telegramUserId, chatId } of await runtime.pendingMemberships(limit)) {
    if (items.length) await sleep(PAUSE_MS);
    items.push(await withRetry(() => telegram.getChatMember(chatId, telegramUserId)).then(
      (member): MembershipReport => ({
        telegramUserId, chatId, status: isInChat(member) ? 'active' : member.status === 'kicked' ? 'kicked' : 'left',
        firstName: member.user.first_name, lastName: member.user.last_name, username: member.user.username,
      }),
      (error): MembershipReport => ({
        telegramUserId, chatId,
        status: error instanceof TelegramError && /user not found|member not found|participant_id_invalid/i.test(error.description) ? 'left' : 'unknown',
      })));
  }
  if (items.length) await runtime.reportMemberships(items);
  return items.length;
}

export const presenceSchedules = (telegram: Telegram, runtime: BotRuntime): Schedule[] => [
  every(SIX_HOURS, `presença de ${runtime.botId}`, () => reconcilePresence(telegram, runtime), 15),
  every(300, `vínculos de ${runtime.botId}`, () => verifyMemberships(telegram, runtime), 90),
];
