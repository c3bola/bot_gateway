import { Telegram } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Community, PermissionSet } from '../../core/api/types';
import { CommandCall, CommandHandler } from '../../core/telegram/commands';
import { esc, formatDateTime, mentionUser, saoPauloNow } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { announceHtml, deleteQuietly, replyHtml, threadOf, toUser, withRetry } from '../../core/telegram/message';
import { renderTemplate, sendTemplate } from '../../core/telegram/templates';
import { pickGroups } from './groups';
import { SILENCED, toChatPermissions } from './permissions';

const setPermissions = (telegram: Telegram, chatId: number, set: PermissionSet) =>
  withRetry(() => telegram.setChatPermissions(chatId, toChatPermissions(set), { use_independent_chat_permissions: true }));

/** Vale na hora só se o grupo está aberto; fechado, a permissão entra quando ele reabrir. */
export async function applyGeneralPermissions(telegram: Telegram, group: Community): Promise<void> {
  if (!isClosed(group)) await setPermissions(telegram, group.chatId, group.config.permissions.general);
}

/** Aplica imediatamente no Telegram as permissões correspondentes ao estado atual do grupo (aberto ou modo noturno). */
export async function applyCurrentPermissions(telegram: Telegram, group: Community): Promise<void> {
  if (group.state.nightActive) {
    await setPermissions(telegram, group.chatId, group.config.permissions.nightMode);
  } else if (!isClosed(group)) {
    await setPermissions(telegram, group.chatId, group.config.permissions.general);
  }
}

/** Abre ou fecha imediatamente um grupo ou um tópico específico a partir do painel. */
export async function setGroupStateFromPanel(
  telegram: Telegram,
  runtime: BotRuntime,
  chatId: number,
  action: 'open' | 'close',
  topicId?: number | null,
): Promise<void> {
  const group = await runtime.community(chatId);
  if (!group) throw Object.assign(new Error('Grupo não registrado neste bot de moderação.'), { statusCode: 404 });
  const open = action === 'open';
  if (topicId !== undefined && topicId !== null) {
    await withRetry(() => (open ? telegram.reopenForumTopic(chatId, topicId) : telegram.closeForumTopic(chatId, topicId)));
    await sendLog(telegram, runtime, 'configuracao',
      `#${open ? 'OPEN' : 'CLOSE'} ${open ? '🔓' : '🔒'} <b>Tópico ${open ? 'reaberto' : 'fechado'} pelo painel</b>\n\n`
      + `<b>• Grupo:</b> ${esc(group.name)}\n<b>• Tópico:</b> <code>${topicId}</code>\n<b>• Data:</b> ${formatDateTime(new Date())}`);
    return;
  }
  await setPermissions(telegram, group.chatId, open ? group.config.permissions.general : SILENCED);
  await runtime.updateCommunity(group.chatId, { state: open ? { closed: null, nightActive: null } : { closed: true } });
  await announceState(telegram, runtime, group, open);
  await sendLog(telegram, runtime, 'configuracao',
    `#${open ? 'OPEN' : 'CLOSE'} ${open ? '🔓' : '🔒'} <b>Grupo ${open ? 'reaberto' : 'fechado'} pelo painel</b>\n\n`
    + `<b>• Grupo:</b> ${esc(group.name)}\n<b>• Data:</b> ${formatDateTime(new Date())}`);
}

/** Intervalos que viram o dia (23:00 às 07:00) também valem. */
export const isNight = (start: string, end: string, time: string): boolean => start <= end ? time >= start && time < end : time >= start || time < end;

const greeting = (time: string): string => time < '12:00' ? '☀️ Bom dia' : time < '18:00' ? '🌤️ Boa tarde' : '🌙 Boa noite';

async function announce(telegram: Telegram, group: Community, template: string): Promise<number | null> {
  if (!template.trim()) return null;
  const { start, end } = group.config.nightMode;
  const { html, buttons } = renderTemplate(template, { start, end, greeting: greeting(saoPauloNow().time) });
  return sendTemplate(telegram, group.chatId, { html, buttons }).then((message) => message.message_id, () => null);
}

/** Publica o aviso configurado, se houver. O de fechamento fica fixado e sai quando o grupo reabre. */
async function announceState(telegram: Telegram, runtime: BotRuntime, group: Community, open: boolean): Promise<boolean> {
  await deleteQuietly(telegram, group.chatId, group.state.closeMessageId);
  const messageId = await announce(telegram, group, open ? group.config.messages.open : group.config.messages.close);
  if (messageId && !open) await telegram.pinChatMessage(group.chatId, messageId, { disable_notification: true }).catch(() => undefined);
  const closeMessageId = open ? null : messageId;
  if (closeMessageId || group.state.closeMessageId) await runtime.updateCommunity(group.chatId, { state: { closeMessageId } });
  return Boolean(messageId);
}

async function startNight(telegram: Telegram, runtime: BotRuntime, group: Community): Promise<void> {
  await setPermissions(telegram, group.chatId, group.config.permissions.nightMode);
  // O estado é gravado antes do aviso, para uma falha no envio não repetir o fechamento a cada minuto.
  await runtime.updateCommunity(group.chatId, { state: { nightActive: true, closed: true } });
  await announceState(telegram, runtime, group, false);
  await logNight(telegram, runtime, group, '🌙', 'Modo noturno ativado');
}

async function endNight(telegram: Telegram, runtime: BotRuntime, group: Community): Promise<void> {
  await setPermissions(telegram, group.chatId, group.config.permissions.general);
  await runtime.updateCommunity(group.chatId, { state: { nightActive: null, closed: null } });
  await announceState(telegram, runtime, group, true);
  await logNight(telegram, runtime, group, '☀️', 'Modo noturno desativado');
}

const logNight = (telegram: Telegram, runtime: BotRuntime, group: Community, icon: string, action: string) => sendLog(telegram, runtime, 'rotinas',
  `#NIGHTMODE ${icon}\n<b>• Grupo:</b> ${esc(group.name)}\n<b>• Ação:</b> ${action}\n<b>• Horário:</b> ${group.config.nightMode.start} às ${group.config.nightMode.end}\n<b>• Data:</b> ${formatDateTime(new Date())}`);

/** Compara o horário com o estado gravado, então um reinício do gateway no meio da noite não perde a troca. */
export async function runNightMode(telegram: Telegram, runtime: BotRuntime): Promise<void> {
  const { time } = saoPauloNow();
  for (const group of await runtime.groups()) {
    const { status, start, end } = group.config.nightMode;
    const shouldBeNight = status && isNight(start, end, time);
    if (shouldBeNight === Boolean(group.state.nightActive)) continue;
    await (shouldBeNight ? startNight : endNight)(telegram, runtime, group).catch((error) => {
      console.error(`[GuardaOi] Modo noturno falhou em ${group.name}:`, error instanceof Error ? error.message : error);
    });
  }
}

async function selectGroups(runtime: BotRuntime, { args, message }: CommandCall): Promise<Community[]> {
  const groups = await runtime.groups();
  if (args) return pickGroups(groups, args);
  return groups.filter((group) => group.chatId === message.chat.id);
}

export function nightModeCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  const toggle = (open: boolean): CommandHandler => async (ctx, call) => {
    const groups = await selectGroups(runtime, call);
    const [icon, done, word] = open ? ['🔓', 'reaberto', 'open'] : ['🔒', 'fechado', 'close'];
    if (!groups.length) return replyHtml(ctx, `❌ Use este comando num grupo registrado, ou <code>/${word} all</code> para todos os grupos.`);
    const results: string[] = [];
    const announced = new Set<number>();
    for (const group of groups) {
      try {
        await setPermissions(ctx.telegram, group.chatId, open ? group.config.permissions.general : SILENCED);
        await runtime.updateCommunity(group.chatId, { state: { closed: open ? null : true } });
        if (await announceState(ctx.telegram, runtime, group, open)) announced.add(group.chatId);
        results.push(`✅ ${esc(group.name)}`);
      } catch {
        results.push(`❌ ${esc(group.name)}`);
      }
    }
    const failed = results.filter((line) => line.startsWith('❌')).length;
    await sendLog(ctx.telegram, runtime, 'configuracao',
      `#${word.toUpperCase()} ${icon} <b>Grupo ${done}</b>\n\n<b>👮 Admin:</b> ${mentionUser(toUser(ctx.from!))}\n<b>📅 Data:</b> ${formatDateTime(new Date())}\n\n${results.join('\n')}`);
    // O aviso configurado já respondeu a quem está no próprio grupo.
    if (groups.length === 1 && announced.has(ctx.chat!.id) && !threadOf(call.message)) return;
    if (groups.length === 1 && !failed) {
      const reply = groups[0].chatId === ctx.chat!.id ? announceHtml : replyHtml;
      return reply(ctx, `${icon} <b>Grupo ${done}!</b>\n\n${open ? 'As permissões configuradas foram aplicadas.\nUse /close para fechar o grupo novamente.' : 'Todas as permissões foram removidas.\nUse /open para reabrir o grupo.'}`);
    }
    await replyHtml(ctx, `${icon} <b>${open ? 'Reabertura' : 'Fechamento'} em massa concluído!</b>\n\n✅ Sucesso: ${results.length - failed}\n❌ Falhas: ${failed}\n\n${results.join('\n')}`);
  };

  return {
    open: toggle(true),
    close: toggle(false),
  };
}

/** Grupo fechado manualmente ou pelo modo noturno. */
export const isClosed = (group: Community): boolean => Boolean(group.state.closed);
