import { Context, Telegraf } from 'telegraf';
import type { InlineKeyboardButton } from 'telegraf/types';
import { BotRuntime } from '../../core/api/runtime';
import { BotContext, Community, CommunityPatch, DetectionScript, ModerationConfig, PermissionScope, PermissionSet } from '../../core/api/types';
import { redisClient } from '../../core/redis';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { esc, mentionPerson } from '../../core/telegram/html';
import { button, editHtml, IncomingMessage, keyboard, replyHtml, requirePrivate } from '../../core/telegram/message';
import { renderTemplate, sendTemplate, toHtml } from '../../core/telegram/templates';
import { logConfig } from './groups';
import { applyGeneralPermissions } from './nightmode';

type Page = { html: string; rows: InlineKeyboardButton[][] };
type Messages = keyof ModerationConfig['messages'];

const PERMISSIONS: Record<keyof PermissionSet, string> = {
  sendMessages: 'Mensagens', sendMedia: 'Mídia', sendStickers: 'Stickers/GIFs', sendPolls: 'Enquetes', embedLinks: 'Links', addUsers: 'Convidar', pinMessages: 'Fixar', changeInfo: 'Alterar info',
};
const SCOPES: Record<PermissionScope, string> = { general: '👥 Grupo aberto', newMembers: '🆕 Novos membros', nightMode: '🌙 Modo noturno', restricted: '🚫 Fora do canal de regras' };
const SCRIPTS: Record<DetectionScript, string> = { russian: 'Russo', arabic: 'Árabe', oriental: 'Oriental' };
const ACTIONS: Record<ModerationConfig['autoDetection']['globalAction'], string> = { ban: 'Banir', mute: 'Silenciar', delete: 'Só apagar' };
const MESSAGES: Partial<Record<Messages, string>> = { welcome: '👋 Boas-vindas', welcomeNight: '🌙 Boas-vindas noturnas', leave: '🚪 Saída', open: '🔓 Abertura', close: '🔒 Fechamento' };
const PAGES: [string, string][] = [
  ['permissions', '🔐 Permissões'], ['warn', '⚠️ Warn'], ['welcome', '👋 Boas-vindas'], ['gifs', '🎞️ GIFs'],
  ['instaban', '🚫 Instaban'], ['nightmode', '🌙 Modo noturno'], ['rules', '📜 Verificação de regras'],
];
const EDIT_TTL = 600;

const check = (value: boolean): string => value ? '✅' : '☑️';
const back = (data: string): InlineKeyboardButton[] => [button('⬅️ Voltar', data)];
const main = (): Page => ({
  html: '⚙️ <b>Configuração do Bot</b>\n\nEscolha uma opção:',
  rows: [[button('👑 Super administrador', 'cfg_admins')], [button('🤝 Parceiros', 'cfg_partners')], [button('👥 Grupos', 'cfg_groups')]],
});

export const shiftTime = (time: string, minutes: number): string => {
  const [hour, minute] = time.split(':').map(Number);
  const total = (hour * 60 + minute + minutes + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

/** Telas de um grupo. Os dados dos botões são `cfg:<chatId>:<tela>[:<ação>]`. */
function groupPage(group: Community, page: string, argument?: string): Page {
  const { config } = group;
  const go = (path: string) => `cfg:${group.chatId}:${path}`;
  const title = (text: string) => `⚙️ <b>${esc(group.name)}</b>\n\n${text}`;
  const stepper = (label: string, name: string, value: string): InlineKeyboardButton[][] => [[button(label, 'noop')], [button('⬇️', go(`${name}:down`)), button(value, 'noop'), button('⬆️', go(`${name}:up`))]];

  switch (page) {
    case 'permissions': {
      const scope = argument as PermissionScope | undefined;
      if (!scope || !(scope in SCOPES)) {
        return { html: title('🔐 <b>Permissões</b>\n\nEscolha o conjunto:'), rows: [...Object.entries(SCOPES).map(([key, text]) => [button(text, go(`permissions:${key}`))]), back(go('home'))] };
      }
      const set = config.permissions[scope];
      return {
        html: title(`🔐 <b>${SCOPES[scope]}</b>\n\nToque para ligar ou desligar.`),
        rows: [...(Object.keys(PERMISSIONS) as (keyof PermissionSet)[]).map((key) => [button(`${check(set[key])} ${PERMISSIONS[key]}`, go(`perm:${scope}:${key}`))]), back(go('permissions'))],
      };
    }
    case 'warn':
      return { html: title('⚠️ <b>Advertências</b>\n\nAo atingir o limite, a pessoa é banida.'), rows: [...stepper('Qtd warns antes do ban', 'warn', String(config.punishments.warnLimit)), back(go('home'))] };
    case 'welcome':
      return {
        html: title('👋 <b>Boas-vindas e mensagens</b>'),
        rows: [
          [button(`${check(config.welcome.status)} Boas-vindas ligadas`, go('welcome:status'))],
          [button(`${check(config.welcome.deletePrevious)} Deletar a mensagem anterior`, go('welcome:deletePrevious'))],
          ...Object.entries(MESSAGES).map(([key, text]) => [button(text, go(`msg:${key}`))]), back(go('home'))],
      };
    case 'msg':
      return {
        html: title(`<b>${MESSAGES[argument as Messages]}</b>\n\n${config.messages[argument as Messages].trim() ? 'Veja ou edite a mensagem atual.' : '<i>Vazia: nada é enviado.</i>'}`),
        rows: [[button('👁️ Ver mensagem', go(`view:${argument}`)), button('✏️ Editar mensagem', go(`edit:${argument}`))], back(go('welcome'))],
      };
    case 'gifs':
      return {
        html: title('🎞️ <b>GIFs e figurinhas</b>\n\nSão apagados depois do tempo escolhido.'),
        rows: [[button(`${check(config.gifs.status)} Apagar automaticamente`, go('gifs:status'))], ...stepper('Tempo (minutos)', 'gifs', String(config.gifs.time)), back(go('home'))],
      };
    case 'instaban':
      return {
        html: title('🚫 <b>Instaban</b>\n\nPunição automática para textos e nomes nestes alfabetos.'),
        rows: [
          ...(Object.keys(SCRIPTS) as DetectionScript[]).map((key) => [button(`${check(config.autoDetection[key].status)} ${SCRIPTS[key]}`, go(`instaban:${key}`))]),
          [button(`Ação: ${ACTIONS[config.autoDetection.globalAction]} 🔁`, go('instaban:action'))], back(go('home'))],
      };
    case 'nightmode':
      return {
        html: title('🌙 <b>Modo noturno</b>\n\nHorário de São Paulo.'),
        rows: [
          [button(`${check(config.nightMode.status)} Modo noturno`, go('nightmode:status'))], ...stepper('Fecha às', 'night_start', config.nightMode.start),
          ...stepper('Abre às', 'night_end', config.nightMode.end), back(go('home'))],
      };
    case 'rules':
      return {
        html: title('📜 <b>Verificação de regras</b>\n\nQuem não está no canal de regras é silenciado até entrar.'),
        rows: [[button(`${check(config.rulesCheck.status)} Exigir canal de regras`, go('rules:status'))], back(go('home'))],
      };
    case 'remove':
      return {
        html: title(`⚠️ <b>Confirmar Remoção</b>\n\nO bot deixa de atuar neste grupo. As configurações ficam guardadas e voltam com /registergroup.\n\n<b>ID:</b> <code>${group.chatId}</code>`),
        rows: [[button('✅ Sim, remover', go('remove:confirm')), button('❌ Cancelar', go('home'))]],
      };
    default:
      return { html: title('Escolha o que configurar:'), rows: [...chunk(PAGES.map(([key, text]) => button(text, go(key))), 2), [button('🗑️ Remover grupo', go('remove'))], back('cfg_groups')] };
  }
}

const chunk = <T>(items: T[], size: number): T[][] => items.length ? [items.slice(0, size), ...chunk(items.slice(size), size)] : [];
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Alteração pedida pelo botão e a tela que volta a ser mostrada. Nulo quando o botão só navega. */
export function changeFor({ config }: Community, page: string, argument?: string, detail?: string): { patch: CommunityPatch['config']; next: [string, string?]; label: string } | null {
  const step = argument === 'up' ? 1 : argument === 'down' ? -1 : 0;
  if (page === 'perm' && argument && argument in SCOPES && detail && detail in PERMISSIONS) {
    const scope = argument as PermissionScope;
    const key = detail as keyof PermissionSet;
    const value = !config.permissions[scope][key];
    return { patch: { permissions: { [scope]: { [key]: value } } }, next: ['permissions', scope], label: `${SCOPES[scope]}: ${PERMISSIONS[key]} ${check(value)}` };
  }
  if (page === 'warn' && step) {
    const warnLimit = clamp(config.punishments.warnLimit + step, 1, 20);
    return { patch: { punishments: { warnLimit } }, next: ['warn'], label: `Limite de warns: ${warnLimit}` };
  }
  if (page === 'welcome' && (argument === 'status' || argument === 'deletePrevious')) {
    const value = !config.welcome[argument];
    return { patch: { welcome: { [argument]: value } }, next: ['welcome'], label: `${argument === 'status' ? 'Boas-vindas' : 'Deletar a mensagem anterior'} ${check(value)}` };
  }
  if (page === 'gifs' && argument) {
    if (argument === 'status') return { patch: { gifs: { status: !config.gifs.status } }, next: ['gifs'], label: `Remoção de GIFs ${check(!config.gifs.status)}` };
    const time = clamp(config.gifs.time + step * 5, 5, 1440);
    return { patch: { gifs: { time } }, next: ['gifs'], label: `GIFs apagados após ${time} min` };
  }
  if (page === 'instaban' && argument) {
    if (argument === 'action') {
      const order = Object.keys(ACTIONS) as ModerationConfig['autoDetection']['globalAction'][];
      const globalAction = order[(order.indexOf(config.autoDetection.globalAction) + 1) % order.length];
      return { patch: { autoDetection: { globalAction } }, next: ['instaban'], label: `Ação do instaban: ${ACTIONS[globalAction]}` };
    }
    if (!(argument in SCRIPTS)) return null;
    const status = !config.autoDetection[argument as DetectionScript].status;
    return { patch: { autoDetection: { [argument]: { status } } }, next: ['instaban'], label: `Detecção ${SCRIPTS[argument as DetectionScript]} ${check(status)}` };
  }
  if (page === 'nightmode' && argument === 'status') {
    return { patch: { nightMode: { status: !config.nightMode.status } }, next: ['nightmode'], label: `Modo noturno ${check(!config.nightMode.status)}` };
  }
  if ((page === 'night_start' || page === 'night_end') && step) {
    const key = page === 'night_start' ? 'start' : 'end';
    const value = shiftTime(config.nightMode[key], step * 30);
    return { patch: { nightMode: { [key]: value } }, next: ['nightmode'], label: `Modo noturno ${key === 'start' ? 'fecha' : 'abre'} às ${value}` };
  }
  if (page === 'rules' && argument === 'status') {
    return { patch: { rulesCheck: { status: !config.rulesCheck.status } }, next: ['rules'], label: `Verificação de regras ${check(!config.rulesCheck.status)}` };
  }
  return null;
}

const editKey = (botId: string, userId: number) => `fnbr:config-edit:${botId}:${userId}`;

/** Texto enviado depois de "Editar mensagem". Verdadeiro se a mensagem foi usada para isso. */
export async function saveEditedMessage(ctx: Context, runtime: BotRuntime, message: IncomingMessage): Promise<boolean> {
  const key = editKey(runtime.botId, ctx.from!.id);
  const pending = await redisClient.get(key).catch(() => null);
  if (!pending || !message.text) return false;
  const [chatId, name] = pending.split(':');
  const group = await runtime.community(Number(chatId));
  if (!group || !await runtime.role(ctx.from!.id, group.id)) return false;
  await redisClient.del(key);
  const text = message.text.trim() === '-' ? '' : toHtml(message);
  await runtime.updateCommunity(group.chatId, { config: { messages: { [name]: text } } });
  await logConfig(ctx, runtime, group.name, `${MESSAGES[name as Messages]}: mensagem alterada`);
  await replyHtml(ctx, '✅ Mensagem salva!', keyboard([[button('👁️ Ver mensagem', `cfg:${chatId}:view:${name}`)], back(`cfg:${chatId}:msg:${name}`)]));
  return true;
}

export function configCommands(): Record<string, CommandHandler> {
  return {
    config: async (ctx) => {
      if (!await requirePrivate(ctx)) return;
      const { html, rows } = main();
      await replyHtml(ctx, html, keyboard(rows));
    },
  };
}

export function registerConfigMenu(bot: Telegraf, runtime: BotRuntime): void {
  const show = (ctx: Context, { html, rows }: Page) => editHtml(ctx, html, keyboard(rows));
  const requireOwner = async (ctx: Context, context: BotContext): Promise<boolean> => {
    if (context.role === 'owner') return true;
    await ctx.answerCbQuery('⛔ Só o dono do bot pode fazer isso.', { show_alert: true });
    return false;
  };

  bot.action('noop', (ctx) => ctx.answerCbQuery());
  registerAction(bot, runtime, /^cfg_main$/, 'admin', (ctx) => show(ctx, main()));

  registerAction(bot, runtime, /^cfg_groups$/, 'admin', async (ctx) => {
    const groups = await runtime.groups();
    await show(ctx, {
      html: groups.length ? '📋 <b>Grupos Registrados</b>\n\nSelecione um grupo:' : '📋 Nenhum grupo registrado. Use /registergroup dentro do grupo.',
      rows: [...groups.slice(0, 50).map((group) => [button(group.name, `cfg:${group.chatId}:home`)]), back('cfg_main')],
    });
  });

  const showPartners = async (ctx: Context) => {
    const partners = await runtime.partners();
    await show(ctx, {
      html: partners.length ? '🤝 <b>Parceiros</b>\n\nSelecione um parceiro:' : '🤝 Nenhum parceiro cadastrado. Use /addpartner respondendo à pessoa no grupo.',
      rows: [...partners.slice(0, 50).map((partner) => [button(partner.name, `cfg_partner_${partner.id}`)]), back('cfg_main')],
    });
  };
  registerAction(bot, runtime, /^cfg_partners$/, 'admin', showPartners);
  registerAction(bot, runtime, /^cfg_partner_(\d+)(_remove|_confirm)?$/, 'admin', async (ctx, [, id, action]) => {
    const partner = (await runtime.partners()).find((item) => item.id === Number(id));
    if (!partner) return showPartners(ctx);
    if (action === '_confirm' && partner.user.telegramId) {
      await runtime.removePartner(partner.user.telegramId);
      await logConfig(ctx, runtime, 'Parceiros', `➖ Parceiro removido: ${esc(partner.name)}`);
      return showPartners(ctx);
    }
    await show(ctx, {
      html: `🤝 <b>${esc(partner.name)}</b>\n\n👤 ${mentionPerson(partner.user)}\n📝 ${esc(partner.description ?? '-')}\n📊 Posts em 30 dias: ${partner.posts}\n🔗 ${partner.inviteLink ?? 'Sem link'}${action ? '\n\n⚠️ <b>Remover este parceiro?</b>' : ''}`,
      rows: [action ? [button('✅ Sim, remover', `cfg_partner_${id}_confirm`), button('❌ Cancelar', `cfg_partner_${id}`)] : [button('🗑️ Remover', `cfg_partner_${id}_remove`)], back('cfg_partners')],
    });
  });

  const showAdmins = async (ctx: Context) => {
    const admins = (await runtime.admins()).filter((admin) => admin.role !== 'owner' && admin.user.telegramId);
    await show(ctx, {
      html: '👑 <b>Administradores do bot</b>\n\nToque para remover. Para incluir, use /addadmin.',
      rows: [...admins.slice(0, 50).map((admin) => [button(`🗑️ ${admin.user.name}`, `cfg_admin_${admin.user.telegramId}`)]), back('cfg_main')],
    });
  };
  registerAction(bot, runtime, /^cfg_admins$/, 'admin', async (ctx, _, context) => await requireOwner(ctx, context) && showAdmins(ctx));
  registerAction(bot, runtime, /^cfg_admin_(\d+)(_confirm)?$/, 'admin', async (ctx, [, id, confirmed], context) => {
    if (!await requireOwner(ctx, context)) return;
    if (!confirmed) {
      return show(ctx, { html: `⚠️ Remover <code>${id}</code> dos administradores do bot?`, rows: [[button('✅ Sim, remover', `cfg_admin_${id}_confirm`), button('❌ Cancelar', 'cfg_admins')]] });
    }
    await runtime.removeAdmin(Number(id), ctx.from!.id);
    await logConfig(ctx, runtime, 'Administração', `➖ Administrador removido: <code>${id}</code>`);
    await showAdmins(ctx);
  });

  registerAction(bot, runtime, /^cfg:(-?\d+):(\w+)(?::(\w+))?(?::(\w+))?$/, 'admin', async (ctx, [, chat, page, argument, detail]) => {
    const group = await runtime.community(Number(chat));
    if (!group) return ctx.answerCbQuery('❌ Grupo não encontrado.', { show_alert: true });

    if (page === 'remove' && argument === 'confirm') {
      await runtime.updateCommunity(group.chatId, { isEnabled: false });
      await logConfig(ctx, runtime, group.name, 'Registro do grupo removido');
      return show(ctx, { html: `✅ <b>Grupo Removido!</b>\n\nO bot não atua mais em <b>${esc(group.name)}</b>.`, rows: [back('cfg_groups')] });
    }
    if ((page === 'view' || page === 'edit') && argument && argument in MESSAGES) {
      const template = group.config.messages[argument as Messages];
      if (page === 'view') {
        if (!template.trim()) return ctx.answerCbQuery('Esta mensagem está vazia.', { show_alert: true });
        const { html, buttons } = renderTemplate(template, { username: mentionPerson({ telegramId: ctx.from!.id, name: ctx.from!.first_name }), start: group.config.nightMode.start, end: group.config.nightMode.end, greeting: '🌙 Boa noite' });
        return sendTemplate(ctx.telegram, ctx.chat!.id, { html, buttons });
      }
      await redisClient.set(editKey(runtime.botId, ctx.from!.id), `${group.chatId}:${argument}`, { EX: EDIT_TTL });
      return show(ctx, {
        html: `✏️ <b>${MESSAGES[argument as Messages]}</b>\n\nEnvie agora o novo texto. A formatação é mantida. Envie <code>-</code> para deixar vazia.\n\n<b>Variáveis:</b> <code>{{username}}</code>, <code>{{start}}</code>, <code>{{end}}</code> e <code>{{button:Texto|https://link}}</code>`,
        rows: [back(`cfg:${chat}:msg:${argument}`)],
      });
    }
    // Sair da tela de edição desiste do texto pendente.
    await redisClient.del(editKey(runtime.botId, ctx.from!.id)).catch(() => undefined);

    const change = changeFor(group, page, argument, detail);
    if (!change) return show(ctx, groupPage(group, page, argument));
    const updated = await runtime.updateCommunity(group.chatId, { config: change.patch });
    if (page === 'perm' && argument === 'general') await applyGeneralPermissions(ctx.telegram, updated);
    await logConfig(ctx, runtime, group.name, change.label);
    await show(ctx, groupPage(updated, ...change.next));
  });
}
