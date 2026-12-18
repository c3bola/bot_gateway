import { Context, Telegram } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Community, CommunityPatch, PermissionSet } from '../../core/api/types';
import { CommandCall, CommandHandler } from '../../core/telegram/commands';
import { esc, formatDateTime, mentionUser, saoPauloNow } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { deleteQuietly, replyHtml, requirePrivate, toUser, withRetry } from '../../core/telegram/message';
import { renderTemplate, sendTemplate, toHtml } from '../../core/telegram/templates';
import { groupList, logConfig, pickGroups } from './groups';
import { SILENCED, toChatPermissions } from './permissions';

const setPermissions = (telegram: Telegram, chatId: number, set: PermissionSet) =>
  withRetry(() => telegram.setChatPermissions(chatId, toChatPermissions(set), { use_independent_chat_permissions: true }));

/** Vale na hora só se o grupo está aberto; fechado, a permissão entra quando ele reabrir. */
export async function applyGeneralPermissions(telegram: Telegram, group: Community): Promise<void> {
  if (!isClosed(group)) await setPermissions(telegram, group.chatId, group.config.permissions.general);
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

async function startNight(telegram: Telegram, runtime: BotRuntime, group: Community): Promise<void> {
  await setPermissions(telegram, group.chatId, group.config.permissions.nightMode);
  // O estado é gravado antes do aviso, para uma falha no envio não repetir o fechamento a cada minuto.
  await runtime.updateCommunity(group.chatId, { state: { nightActive: true, closed: true } });
  const closeMessageId = await announce(telegram, group, group.config.messages.close);
  if (closeMessageId) {
    await telegram.pinChatMessage(group.chatId, closeMessageId, { disable_notification: true }).catch(() => undefined);
    await runtime.updateCommunity(group.chatId, { state: { closeMessageId } });
  }
  await logNight(telegram, runtime, group, '🌙', 'Modo noturno ativado');
}

async function endNight(telegram: Telegram, runtime: BotRuntime, group: Community): Promise<void> {
  await setPermissions(telegram, group.chatId, group.config.permissions.general);
  await runtime.updateCommunity(group.chatId, { state: { nightActive: null, closed: null, closeMessageId: null } });
  await deleteQuietly(telegram, group.chatId, group.state.closeMessageId);
  await announce(telegram, group, group.config.messages.open);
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

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const normalizeTime = (value: string): string | null => TIME.test(value) ? value.padStart(5, '0') : null;

export function nightModeCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  const toggle = (open: boolean): CommandHandler => async (ctx, call) => {
    const groups = await selectGroups(runtime, call);
    const [icon, done, word] = open ? ['🔓', 'reaberto', 'open'] : ['🔒', 'fechado', 'close'];
    if (!groups.length) return replyHtml(ctx, `❌ Use este comando num grupo registrado, ou <code>/${word} all</code> para todos os grupos.`);
    const results: string[] = [];
    for (const group of groups) {
      try {
        await setPermissions(ctx.telegram, group.chatId, open ? group.config.permissions.general : SILENCED);
        await runtime.updateCommunity(group.chatId, { state: { closed: open ? null : true } });
        results.push(`✅ ${esc(group.name)}`);
      } catch {
        results.push(`❌ ${esc(group.name)}`);
      }
    }
    const failed = results.filter((line) => line.startsWith('❌')).length;
    await sendLog(ctx.telegram, runtime, 'configuracao',
      `#${word.toUpperCase()} ${icon} <b>Grupo ${done}</b>\n\n<b>👮 Admin:</b> ${mentionUser(toUser(ctx.from!))}\n<b>📅 Data:</b> ${formatDateTime(new Date())}\n\n${results.join('\n')}`);
    if (groups.length === 1 && !failed) {
      return replyHtml(ctx, `${icon} <b>Grupo ${done}!</b>\n\n${open ? 'As permissões configuradas foram aplicadas.\nUse /close para fechar o grupo novamente.' : 'Todas as permissões foram removidas.\nUse /open para reabrir o grupo.'}`);
    }
    await replyHtml(ctx, `${icon} <b>${open ? 'Reabertura' : 'Fechamento'} em massa concluído!</b>\n\n✅ Sucesso: ${results.length - failed}\n❌ Falhas: ${failed}\n\n${results.join('\n')}`);
  };

  const list: CommandHandler = async (ctx) => {
    const groups = await runtime.groups();
    const lines = groups.map(({ name, config: { nightMode }, state }) =>
      `<b>${esc(name)}</b>\n${nightMode.status ? '✅ Ligado' : '❌ Desligado'} · 🌙 ${nightMode.start} → ☀️ ${nightMode.end}${state.nightActive ? ' · em vigor agora' : ''}`);
    await replyHtml(ctx, `📅 <b>Agendamentos de Modo Noturno</b>\n\n<b>🌍 Fuso:</b> Horário de São Paulo\n<b>📊 Total:</b> ${groups.length} grupos\n\n${lines.join('\n\n') || '<i>Nenhum grupo registrado.</i>'}`);
  };

  const setMessage = (key: 'open' | 'close', label: string): CommandHandler => async (ctx, { args, message }) => {
    if (!await requirePrivate(ctx)) return;
    const groups = await runtime.groups();
    const replied = message.reply_to_message;
    const selected = pickGroups(groups, args || 'all');
    if (!replied?.text && !replied?.caption) {
      return replyHtml(ctx, `💬 <b>Mensagem de ${label}</b>\n\n1. Envie aqui o texto desejado.\n2. Responda a ele com <code>/${key}message [grupo|all]</code>.\n\n`
        + `<b>Variáveis:</b> <code>{{greeting}}</code>, <code>{{start}}</code>, <code>{{end}}</code> e <code>{{button:Texto|https://link}}</code>\n\n<b>Grupos:</b>\n${groupList(groups)}`);
    }
    if (!selected.length) return replyHtml(ctx, `❌ Grupo não encontrado.\n\n${groupList(groups)}`);
    for (const group of selected) await runtime.updateCommunity(group.chatId, { config: { messages: { [key]: toHtml(replied) } } });
    const names = selected.map((group) => esc(group.name)).join(', ');
    await logConfig(ctx, runtime, selected.map((group) => group.name).join(', '), `Mensagem de ${label} alterada`);
    await replyHtml(ctx, `✅ Mensagem de ${label} salva em: ${names}`);
  };

  const enable = (status: boolean): CommandHandler => async (ctx, call) => {
    const groups = await selectGroups(runtime, call);
    if (!groups.length) return replyHtml(ctx, `❌ Use no grupo ou informe qual: <code>/nightmode${status ? 'on' : 'off'} [grupo|all]</code>\n\n${groupList(await runtime.groups())}`);
    await update(ctx, groups, { config: { nightMode: { status } } }, `Modo noturno ${status ? 'ligado' : 'desligado'}`);
  };

  async function update(ctx: Context, groups: Community[], changes: CommunityPatch, action: string): Promise<void> {
    for (const group of groups) await runtime.updateCommunity(group.chatId, changes);
    await logConfig(ctx, runtime, groups.map((group) => group.name).join(', '), action);
    await replyHtml(ctx, `✅ ${action} em: ${groups.map((group) => esc(group.name)).join(', ')}`);
  }

  return {
    open: toggle(true),
    close: toggle(false),
    listagendamentos: list,
    nightmodeon: enable(true),
    nightmodeoff: enable(false),
    nightmodestatus: list,
    openmessage: setMessage('open', 'abertura'),
    closemessage: setMessage('close', 'fechamento'),
    agendarnoturno: async (ctx, call) => {
      if (!call.args) return list(ctx, call);
      // Aceita "grupo 23:00 07:00" e o formato antigo "grupo#23:00#07:00".
      const parts = call.args.split(/[\s#]+/);
      const [start, end] = parts.slice(-2).map(normalizeTime);
      const groups = pickGroups(await runtime.groups(), parts.slice(0, -2).join(' '));
      if (!start || !end || start === end || !groups.length) {
        return replyHtml(ctx, `❌ <b>Como usar:</b>\n<code>/agendarnoturno [grupo|geral] [início] [fim]</code>\n\n<b>Exemplo:</b>\n<code>/agendarnoturno geral 00:30 05:30</code>\n\n<b>Grupos:</b>\n${groupList(await runtime.groups())}`);
      }
      await update(ctx, groups, { config: { nightMode: { status: true, start, end } } }, `Modo noturno das ${start} às ${end}`);
    },
  };
}

/** Grupo fechado manualmente ou pelo modo noturno. */
export const isClosed = (group: Community): boolean => Boolean(group.state.closed);
