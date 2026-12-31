import { Context, Telegram } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { BlacklistEntry, Community, DetectionScript, ModerationConfig, TelegramUser } from '../../core/api/types';
import { cached, once } from '../../core/cache';
import { isTitleOnly } from '../../core/telegram/clubTitle';
import { esc, formatDateTime, fullName, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { deleteQuietly, IncomingMessage, toUser } from '../../core/telegram/message';
import { punish } from './moderation.actions';
import { enforceRules } from './rules';

const SCRIPTS: Record<DetectionScript, { pattern: RegExp; label: string }> = {
  arabic: { pattern: /[؀-ۿݐ-ݿࢠ-ࣿ]/, label: 'árabes' },
  russian: { pattern: /[А-Яа-яЁё]/, label: 'russos' },
  oriental: { pattern: /[一-鿿㐀-䶿豈-﫿⺀-⻿　-〿]/, label: 'orientais' },
};

/** Alfabeto bloqueado encontrado no texto, ou nulo. */
export function detectScript(text: string, config: ModerationConfig['autoDetection']): string | null {
  const script = (Object.keys(SCRIPTS) as DetectionScript[]).find((key) => config[key].status && SCRIPTS[key].pattern.test(text));
  return script ? SCRIPTS[script].label : null;
}

/** "https://www.T.me/Grupo/", "@grupo" e "t.me/grupo" são o mesmo endereço. */
export const normalizeLink = (link: string): string => link.trim().toLowerCase()
  .replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/^telegram\.me\//, 't.me/').replace(/^@/, 't.me/').replace(/[/.,;!?)]+$/, '');

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LINKS = /https?:\/\/\S+|(?:[\w-]+\.)+[a-z]{2,}(?:\/\S*)?|@[a-zA-Z0-9_]{5,}/gi;

/** Bloqueia o endereço, os subdomínios e tudo abaixo dele, sem atingir nomes parecidos. */
export function findBlocked(
  message: Pick<IncomingMessage, 'text' | 'caption' | 'entities' | 'caption_entities'>, entries: BlacklistEntry[], groupId: string,
): BlacklistEntry | undefined {
  const text = message.text ?? message.caption ?? '';
  const hidden = (message.entities ?? message.caption_entities ?? []).flatMap((entity) => entity.type === 'text_link' ? [entity.url] : []);
  const links = [...(text.match(LINKS) ?? []), ...hidden].map(normalizeLink);
  return entries.filter((entry) => !entry.groupId || entry.groupId === groupId).find((entry) => {
    if (entry.kind === 'word') {
      return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegex(entry.pattern.toLowerCase())}($|[^\\p{L}\\p{N}])`, 'u').test(text.toLowerCase());
    }
    const pattern = normalizeLink(entry.pattern);
    // "t.me/+" barra todo convite: o próprio endereço cadastrado já termina no separador.
    const isPrefix = /[^\p{L}\p{N}]$/u.test(pattern);
    return links.some((link) => link === pattern || (link.startsWith(pattern) && (isPrefix || /[/?#:]/.test(link[pattern.length])))
      || (!pattern.includes('/') && link.split(/[/?#:]/)[0].endsWith(`.${pattern}`)));
  });
}

/** Sem acento, sem letras enfeitadas e sem caracteres invisíveis: "𝗩𝗲𝗻𝗱𝗼 Côntás" é "vendo contas". */
const plain = (text: string): string => text.normalize('NFKD').replace(/[\p{M}\p{Cf}]/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const PROFILE_FIELDS = { firstName: 'no nome', lastName: 'no sobrenome', bio: 'na bio' } as const;
type Profile = Partial<Record<keyof typeof PROFILE_FIELDS, string | null>>;

/** A palavra barrada e onde ela está, só nos campos ligados no painel. Vale a palavra inteira, nunca um pedaço dela. */
export function findInProfile(profile: Profile, check: ModerationConfig['profileCheck']): { word: string; where: string } | null {
  if (!check?.status) return null;
  const words = check.words.filter((word) => plain(word));
  for (const field of ['firstName', 'lastName', 'bio'] as const) {
    const text = check[field] && profile[field] ? plain(profile[field]!) : '';
    const word = text && words.find((item) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegex(plain(item))}($|[^\\p{L}\\p{N}])`, 'u').test(text));
    if (word) return { word, where: PROFILE_FIELDS[field] };
  }
  return null;
}

const BIO_SECONDS = 6 * 3600;
/** A bio como o Telegram mostra. Quem a esconde, ou uma falha na consulta, não é punido por ela. */
async function bioOf(telegram: Telegram, runtime: BotRuntime, userId: number): Promise<string> {
  const load = () => telegram.getChat(userId).then((chat) => ('bio' in chat && chat.bio) || '');
  const key = `fnbr:bio:${runtime.botId}:${userId}`;
  // Sem resposta, tenta de novo em alguns minutos, e não a cada mensagem.
  return cached(key, BIO_SECONDS, load).catch(() => cached(key, 600, async () => ''));
}

/**
 * Confere o perfil ao entrar e a cada mensagem, porque o nome e a bio mudam depois. A mensagem de quem é punido também sai.
 * Com "só avisar", a equipe recebe um aviso por dia de cada pessoa e nada mais acontece.
 */
export async function checkProfile(telegram: Telegram, runtime: BotRuntime, group: Community, user: TelegramUser, message?: IncomingMessage): Promise<'ban' | 'mute' | null> {
  const check = group.config.profileCheck;
  if (!check?.status || !check.words.length) return null;
  // Nas mensagens a equipe já ficou de fora; na entrada, é aqui.
  if (!message && await runtime.role(user.id, group.id)) return null;
  const found = findInProfile(user, check) ?? (check.bio ? findInProfile({ bio: await bioOf(telegram, runtime, user.id) }, check) : null);
  if (!found) return null;
  const reason = `Perfil: "${found.word}" ${found.where}`.slice(0, 500);
  if (check.action === 'notify') {
    if (await once(`profile:${runtime.botId}:${group.chatId}:${user.id}`, 86_400)) await sendLog(telegram, runtime, 'deteccao',
      `#PERFIL 🔎 <b>Palavra barrada no perfil</b>\n\n<b>• Usuário:</b> ${mentionUser(user)}\n<b>• ID:</b> ${runtime.userTag(user.id, group.chatId)}\n<b>• Grupo:</b> ${esc(group.name)}\n<b>• Motivo:</b> ${esc(reason)}\n<b>• Data:</b> ${formatDateTime(new Date())}\n\nNada foi feito: o grupo está em “só avisar”.`,
      undefined, { chatId: group.chatId, targetId: user.id, summary: `${reason} em ${group.name}` });
    return null;
  }
  if (message) await deleteQuietly(telegram, group.chatId, message.message_id);
  // Várias mensagens seguidas são uma punição só.
  if (await once(`profile-punish:${runtime.botId}:${group.chatId}:${user.id}`, 30)) {
    await punish(telegram, runtime, { type: check.action, user, chatId: group.chatId, source: 'auto-detection', reason },
      { userId: user.id, name: fullName(user), username: user.username, by: 'Sistema (perfil)', originalText: message?.text ?? message?.caption }, 'deteccao');
  }
  return check.action;
}

/** Administradores do grupo e da equipe do bot não passam pelos filtros. */
async function isExempt(telegram: Telegram, runtime: BotRuntime, group: Community, userId: number): Promise<boolean> {
  if (await runtime.role(userId, group.id)) return true;
  const admins = await cached(`fnbr:chat-staff:${runtime.botId}:${group.chatId}`, 300,
    () => telegram.getChatAdministrators(group.chatId).then((members) => members.filter((member) => !isTitleOnly(member)).map((member) => member.user.id)));
  return admins.includes(userId);
}

/** Verdadeiro quando a mensagem foi barrada e nada mais deve ser feito com ela. */
export async function filterMessage(ctx: Context, runtime: BotRuntime, group: Community, message: IncomingMessage): Promise<boolean> {
  const user = toUser(message.from!);
  if (await isExempt(ctx.telegram, runtime, group, user.id)) return false;
  const text = message.text ?? message.caption ?? '';

  const blocked = text ? findBlocked(message, await runtime.blacklist(), group.id) : undefined;
  if (blocked) {
    await deleteQuietly(ctx.telegram, group.chatId, message.message_id);
    await punish(ctx.telegram, runtime,
      { type: 'ban', user, chatId: group.chatId, source: 'auto-ban-blacklist', reason: `Conteúdo proibido: ${blocked.pattern}`.slice(0, 500) },
      { userId: user.id, name: fullName(user), username: user.username, by: 'Sistema (lista negra)', originalText: text });
    return true;
  }

  const script = detectScript(text, group.config.autoDetection);
  if (script) {
    await deleteQuietly(ctx.telegram, group.chatId, message.message_id);
    await punishScript(ctx.telegram, runtime, group, user, `Auto-detecção: caracteres ${script} na mensagem`, text);
    return true;
  }
  if (await checkProfile(ctx.telegram, runtime, group, user, message)) return true;
  return !text.startsWith('/') && enforceRules(ctx.telegram, runtime, group, user, message);
}

export async function punishScript(telegram: Telegram, runtime: BotRuntime, group: Community, user: TelegramUser, reason: string, originalText?: string): Promise<void> {
  const { globalAction } = group.config.autoDetection;
  if (globalAction === 'delete') {
    await sendLog(telegram, runtime, 'deteccao',
      `#DETECCAO 🔎\n\n<b>• Usuário:</b> ${mentionUser(user)}\n<b>• ID:</b> ${runtime.userTag(user.id, group.chatId)}\n<b>• Grupo:</b> ${esc(group.name)}\n<b>• Motivo:</b> ${esc(reason)}\n<b>• Data:</b> ${formatDateTime(new Date())}`
      + (originalText ? `\n\n<b>📜 Mensagem original:</b>\n<pre>${esc(originalText.slice(0, 1500))}</pre>` : ''),
      undefined, { outcome: 'applied', chatId: group.chatId, targetId: user.id, summary: `Mensagem apagada em ${group.name}: ${reason}` });
    return;
  }
  await punish(telegram, runtime, { type: globalAction, user, chatId: group.chatId, source: 'auto-detection', reason },
    { userId: user.id, name: fullName(user), username: user.username, by: 'Sistema (detecção automática)', originalText }, 'deteccao');
}

/** GIFs e figurinhas saem depois do prazo configurado no grupo. */
export async function scheduleMediaRemoval(runtime: BotRuntime, group: Community, message: IncomingMessage): Promise<void> {
  const { status, time } = group.config.gifs;
  if (status && (message.animation || message.sticker)) {
    await runtime.scheduleDeletion(group.chatId, message.message_id, Math.max(1, time) * 60, 'gif', message.from?.id);
  }
}
