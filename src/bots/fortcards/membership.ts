import { Telegram } from 'telegraf';

const TIMEOUT_MS = 4_000;
const MEMBER = new Set(['creator', 'administrator', 'member']);
const WARN_MS = 60 * 60 * 1000;
const warned = new Map<string, number>();

export const isInside = (member: { status: string; is_member?: boolean }): boolean => MEMBER.has(member.status) || (member.status === 'restricted' && Boolean(member.is_member));

/** A conferência se repete para todo mundo: um canal sem acesso avisa uma vez por hora, e não a cada pessoa. */
function warn(chat: string, error: unknown): void {
  if (Date.now() - (warned.get(chat) ?? 0) < WARN_MS) return;
  warned.set(chat, Date.now());
  console.warn(`[FortCards] Participação em ${chat} não conferida: ${error instanceof Error ? error.message : 'falha desconhecida'}`);
}

/**
 * Em quais destes canais ou grupos a pessoa está e em quais certamente não está. O que o bot não consegue ver (não é administrador, ou o
 * Telegram demorou) fica fora das duas listas: a API retira a recompensa de quem saiu, e uma falha não pode parecer uma saída.
 */
export async function checkChats(telegram: Telegram, userId: number, chats: string[]): Promise<{ joined: string[]; left: string[] }> {
  const deadline = new Promise<null>((resolve) => { setTimeout(resolve, TIMEOUT_MS, null).unref(); });
  const checks = await Promise.all(chats.map((chat) => Promise.race([
    deadline,
    telegram.getChatMember(chat, userId).then(isInside, (error) => {
      warn(chat, error);
      return null;
    }),
  ])));
  return { joined: chats.filter((_, index) => checks[index] === true), left: chats.filter((_, index) => checks[index] === false) };
}
