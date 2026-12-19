import { Context, Telegram } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { BlacklistEntry, Community, DetectionScript, ModerationConfig, TelegramUser } from '../../core/api/types';
import { cached } from '../../core/cache';
import { esc, formatDateTime, fullName, mentionUser, messageLink } from '../../core/telegram/html';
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

/** Bloqueia o endereço e tudo abaixo dele, sem atingir nomes parecidos. */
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
    return links.some((link) => link === pattern || (link.startsWith(pattern) && /[/?#]/.test(link[pattern.length])));
  });
}

/** Administradores do grupo e da equipe do bot não passam pelos filtros. */
async function isExempt(telegram: Telegram, runtime: BotRuntime, group: Community, userId: number): Promise<boolean> {
  if (await runtime.role(userId, group.id)) return true;
  const admins = await cached(`fnbr:chat-admins:${runtime.botId}:${group.chatId}`, 300,
    () => telegram.getChatAdministrators(group.chatId).then((members) => members.map((member) => member.user.id)));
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
  return !text.startsWith('/') && enforceRules(ctx.telegram, runtime, group, user, message);
}

export async function punishScript(telegram: Telegram, runtime: BotRuntime, group: Community, user: TelegramUser, reason: string, originalText?: string): Promise<void> {
  const { globalAction } = group.config.autoDetection;
  if (globalAction === 'delete') {
    await sendLog(telegram, runtime, 'deteccao',
      `#DETECCAO 🔎\n\n<b>• Usuário:</b> ${mentionUser(user)}\n<b>• ID:</b> <code>${user.id}</code>\n<b>• Grupo:</b> ${esc(group.name)}\n<b>• Motivo:</b> ${esc(reason)}\n<b>• Data:</b> ${formatDateTime(new Date())}`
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

/** `#parceiro` numa mídia enviada por parceiro fixa a mensagem e conta a divulgação. */
export async function handlePartnerPost(ctx: Context, runtime: BotRuntime, group: Community, message: IncomingMessage): Promise<void> {
  const hasMedia = message.photo ?? message.video ?? message.animation ?? message.document;
  if (!hasMedia || !/#parceir[oa]\b/i.test(message.caption ?? '')) return;
  const post = await runtime.recordPartnerPost(message.from!.id, group.chatId, message.message_id);
  if (!post) return;
  await ctx.telegram.pinChatMessage(group.chatId, message.message_id, { disable_notification: true }).catch(() => undefined);
  await sendLog(ctx.telegram, runtime, 'divulgacao',
    `#PARCEIRO 📌 <b>Post de Parceiro Fixado</b>\n\n<b>👤 Parceiro:</b> ${esc(post.partner.name)}\n<b>🆔 ID:</b> <code>${message.from!.id}</code>\n<b>💬 Grupo:</b> ${esc(group.name)}\n`
    + `<b>📊 Posts hoje:</b> ${post.postsToday}\n<b>📝 Legenda:</b> ${esc(message.caption!.slice(0, 200))}\n<b>🔗 Link:</b> <a href="${messageLink(group.chatId, message.message_id)}">Ver mensagem</a>\n<b>📅 Data:</b> ${formatDateTime(new Date())}`,
    undefined, { outcome: 'applied', chatId: group.chatId, actorId: message.from!.id });
}
