import { Telegram } from 'telegraf';

const TIMEOUT_MS = 4_000;
const MEMBER = new Set(['creator', 'administrator', 'member']);

/** Em quais destes canais ou grupos a pessoa está. O que o bot não consegue ver (não é administrador) conta como fora. */
export async function joinedChats(telegram: Telegram, userId: number, chats: string[]): Promise<string[]> {
  const deadline = new Promise<false>((resolve) => { setTimeout(resolve, TIMEOUT_MS, false).unref(); });
  const checks = await Promise.all(chats.map((chat) => Promise.race([
    deadline,
    telegram.getChatMember(chat, userId).then((member) => MEMBER.has(member.status) || (member.status === 'restricted' && member.is_member), (error) => {
      console.warn(`[FortCards] Participação em ${chat} não conferida: ${error instanceof Error ? error.message : 'falha desconhecida'}`);
      return false;
    }),
  ])));
  return chats.filter((_, index) => checks[index]);
}
