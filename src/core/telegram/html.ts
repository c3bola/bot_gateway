import { Person, TelegramUser } from '../api/types';

export const esc = (value: unknown): string => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const fullName = (user: TelegramUser): string => [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || String(user.id);

export const mention = (id: number, name: string): string => `<a href="tg://user?id=${id}">${esc(name)}</a>`;
export const mentionUser = (user: TelegramUser): string => mention(user.id, fullName(user));
export const mentionPerson = (person: Pick<Person, 'telegramId' | 'name'>): string => person.telegramId ? mention(person.telegramId, person.name) : esc(person.name);

/** Quem é da equipe aparece nos logs só pelo nome, sem link nem notificação. Um `@` no próprio nome também não chama ninguém. */
export const plainName = (name: string): string => esc(name).replace(/@/g, '@\u200b');
export const staffName = (user: TelegramUser): string => plainName(fullName(user));

/**
 * ID da pessoa como hashtag, `#BR123`: tocar nele pesquisa os logs dela, enquanto um número sozinho abre o discador do celular.
 * As letras dizem o modo de jogo do grupo. Fica fora de `<code>`, onde o Telegram não reconhece hashtags.
 */
export function userTag(id: number | string | null | undefined, mode?: string | null): string {
  const prefix = /salve o mundo/i.test(mode ?? '') ? 'STW' : /lego/i.test(mode ?? '') ? 'LEGO' : 'BR';
  return id ? `#${prefix}${id}` : 'desconhecido';
}

/** Link para mensagem de supergrupo privado. Grupos comuns não têm endereço. */
export const messageLink = (chatId: number, messageId: number): string => `https://t.me/c/${String(chatId).replace(/^-100/, '')}/${messageId}`;

/** Divide um texto longo em mensagens, sempre em quebras de linha. */
export function splitText(lines: string[], limit = 4000): string[] {
  const parts: string[] = [];
  let current = '';
  for (const line of lines) {
    if (current && current.length + line.length + 1 > limit) {
      parts.push(current);
      current = '';
    }
    current += (current ? '\n' : '') + line.slice(0, limit);
  }
  return current ? [...parts, current] : parts;
}

const SAO_PAULO = 'America/Sao_Paulo';
export const formatDateTime = (value: string | Date): string => new Date(value).toLocaleString('pt-BR', { timeZone: SAO_PAULO, dateStyle: 'short', timeStyle: 'short' });
/** Datas sem hora (YYYY-MM-DD) não passam por fuso, para não mudarem de dia. */
export const formatDate = (value: string | Date): string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  ? value.split('-').reverse().join('/')
  : new Date(value).toLocaleDateString('pt-BR', { timeZone: SAO_PAULO });
export const formatMoney = (value: number): string => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Data e hora de São Paulo como `YYYY-MM-DD` e `HH:MM`. */
export function saoPauloNow(now = new Date()): { date: string; time: string } {
  const [date, time] = now.toLocaleString('sv-SE', { timeZone: SAO_PAULO }).split(' ');
  return { date, time: time.slice(0, 5) };
}
