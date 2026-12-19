import { Context } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Community } from '../../core/api/types';
import { esc, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { groupIdOf, replyHtml, toUser } from '../../core/telegram/message';

/** Nome curto usado nos comandos feitos no privado: "Fortnite Brasil" vira `fortnite_brasil`. */
export const groupKey = (name: string): string =>
  name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'grupo';

/** Aceita o nome curto, o ID ou `all`/`todos`/`geral`. */
export function pickGroups(groups: Community[], input: string): Community[] {
  const key = input.trim().toLowerCase();
  if (['all', 'todos', 'geral'].includes(key)) return groups;
  return groups.filter((group) => groupKey(group.name) === groupKey(key) || String(group.chatId) === key);
}

export const groupList = (groups: Community[]): string => groups.map((group) => `• <code>${groupKey(group.name)}</code> - ${esc(group.name)}`).join('\n') || '<i>Nenhum grupo registrado.</i>';

/** Alterações de configuração feitas pelo Telegram ficam registradas no tópico de configuração. */
export function logConfig(ctx: Context, runtime: BotRuntime, group: string, action: string): Promise<unknown> {
  return sendLog(ctx.telegram, runtime, 'configuracao',
    `#CONFIG 🔧\n<b>• Adm:</b> ${mentionUser(toUser(ctx.from!))}\n<b>• Grupo:</b> ${esc(group)}\n<b>• Ação:</b> ${action}`,
    undefined, { outcome: 'applied', chatId: groupIdOf(ctx), actorId: ctx.from!.id });
}

export async function requireGroup(ctx: Context, runtime: BotRuntime): Promise<Community | null> {
  const group = ctx.chat && ctx.chat.type !== 'private' ? await runtime.community(ctx.chat.id) : undefined;
  if (!group) await replyHtml(ctx, '❌ Este comando só funciona em grupos registrados da comunidade.');
  return group ?? null;
}
