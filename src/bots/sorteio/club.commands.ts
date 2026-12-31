import { Context, Telegraf } from 'telegraf';
import type { InlineKeyboardButton } from 'telegraf/types';
import { BotRuntime } from '../../core/api/runtime';
import { ClubPlan, ClubRights } from '../../core/api/types';
import { benefitLines, clubConfirmation, clubGroupButtons, daysLeft } from '../../core/telegram/clubNotice';
import { MAX_TITLE, syncClubMember, titleHolders, titleSummary } from '../../core/telegram/clubTitle';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { respond } from '../../core/telegram/customCommands';
import { esc, formatDate, formatMoney, mentionUser, staffName } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, isPrivateChat, keyboard, mediaOf, privateLink, repliedMessage, replyHtml, sendPrivate, toUser } from '../../core/telegram/message';
import { scheduleText, upgradeCommand } from './club.upgrade';
import { parsePayment } from './parse';

const DAY_MS = 86_400_000;

const SUB_HELP = '💳 <b>Registrar assinatura</b>\n\nEncaminhe para cá o comprovante enviado pela pessoa e responda a ele com:\n\n• <code>/sub</code> - 30 dias, no valor do plano da pessoa\n• <code>/sub meses#valor</code> - ex.: <code>/sub 3#9</code>\n'
  + '• <code>/sub DD/MM/AAAA#DD/MM/AAAA#valor</code> - ex.: <code>/sub 01/12/2026#31/12/2026#3</code>';

const expiresText = (expiresAt: string | null): string => {
  if (!expiresAt) return '';
  const days = daysLeft(expiresAt);
  return `📆 Válido até ${formatDate(expiresAt)} (${days < 1 ? 'termina hoje' : days === 1 ? 'falta 1 dia' : `faltam ${days} dias`})`;
};

/** `/plano`: tudo o que a pessoa tem, o caminho para o grupo do Clubinho e, para quem não assina, como assinar. */
export async function showPlan(ctx: Context, runtime: BotRuntime, isPersonal = true): Promise<void> {
  const userId = ctx.from!.id;
  const rights = await runtime.clubRights(userId);
  if (!rights) return respond(ctx, runtime, 'plano/none', {}, keyboard([[button('⭐ Assinar o Clubinho', 'club_pix')], [button('✅ Já paguei', 'mp_reg_start')]]));
  const values = { plan: esc(rights.planName), expires: expiresText(rights.expiresAt) };
  if (rights.isSuspended) return respond(ctx, runtime, 'plano/suspended', values);
  // O convite serve para uma entrada: numa resposta que o grupo vê, outra pessoa poderia usá-lo.
  const canInvite = isPersonal || isPrivateChat(ctx);
  const [{ upgrades, order }, holders, group] = await Promise.all([
    runtime.clubUpgrades(userId), titleHolders(), canInvite ? clubGroupButtons(userId) : [{ text: '🚪 Abrir o Clubinho no privado', url: privateLink(ctx, 'plano') }]]);
  const title = rights.benefits.tagCustomizada && holders.find((item) => item.telegramId === userId)?.customTag;
  const actions: InlineKeyboardButton[] = [
    ...(rights.expiresAt ? [button('🔁 Renovar', 'club_pix')] : []), ...(upgrades.length && !order ? [button('⬆️ Upgrade', 'up_list')] : [])];
  const rows = [...group.map((item): InlineKeyboardButton[] => [item]), ...(actions.length ? [actions] : [])];
  await respond(ctx, runtime, 'plano', {
    ...values, title: title ? `🏷️ <b>Título:</b> ${esc(title)}` : '', schedule: scheduleText(rights.schedule), benefits: benefitLines(rights).join('\n'), quotas: quotaLines(rights),
    upgrade: order ? `⏳ Upgrade para ${esc(order.planName)} esperando o seu PIX de ${formatMoney(order.price)}. Veja em /upgrade.` : '',
  }, rows.length ? keyboard(rows) : undefined);
}

/** `/pix`: os planos, a chave e o que fazer depois de pagar. */
export async function showPix(ctx: Context, runtime: BotRuntime): Promise<unknown> {
  const [config, plans] = await Promise.all([runtime.cashConfig(), runtime.clubPlans()]);
  if (!config.pixKey) return replyHtml(ctx, '⚠️ A chave PIX ainda não foi cadastrada. Fale com um administrador.');
  const months = [3, 6, 12].map((count) => `• ${count} meses = ${formatMoney(count * config.baseValue)}`).join('\n');
  return respond(ctx, runtime, 'pix', {
    base_value: formatMoney(config.baseValue), plans: planLines(plans), months, pix_key: esc(config.pixKey), holder: config.pixHolder ? `👤 <b>Titular:</b> ${esc(config.pixHolder)}` : '',
  }, keyboard([[button('✅ Já paguei: liberar agora', 'mp_reg_start')]]));
}

/** Num grupo, o botão de assinar continua no privado, onde a pessoa vai colar o comprovante. */
export function registerClubButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^club_pix$/, 'community', (ctx) =>
    isPrivateChat(ctx) ? showPix(ctx, runtime) : ctx.answerCbQuery(undefined, { url: privateLink(ctx, 'pix') }));
}

export function clubCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    plano: (ctx, { access }) => showPlan(ctx, runtime, access.isEphemeral),

    upgrade: upgradeCommand(runtime),

    pix: (ctx) => showPix(ctx, runtime),

    sub: async (ctx, { args, message }) => {
      const receipt = repliedMessage(message);
      if (!receipt) return replyHtml(ctx, SUB_HELP);
      const origin = receipt.forward_origin;
      if (!origin) return replyHtml(ctx, '❌ <b>O comprovante precisa ser encaminhado do assinante.</b>\n\nPeça que a pessoa envie o comprovante para você, encaminhe para este chat e responda com /sub.');
      if (!origin.sender_user) return replyHtml(ctx, '❌ <b>Não foi possível identificar o assinante.</b>\n\nA privacidade dele esconde o autor das mensagens encaminhadas. Registre o pagamento pelo painel, em Clubinho.');
      if (origin.sender_user.is_bot) return replyHtml(ctx, '❌ Um bot não pode ser assinante.');
      const media = mediaOf(receipt);
      if (media?.type !== 'photo' && media?.type !== 'document') return replyHtml(ctx, '❌ A mensagem respondida deve ter uma foto ou um arquivo (comprovante).');
      const payment = parsePayment(args);
      if (!payment) return replyHtml(ctx, `❌ <b>Formato inválido.</b>\n\n${SUB_HELP}`);

      const user = toUser(origin.sender_user);
      const subscriber = await runtime.registerPayment({ ...payment, user, requestedBy: ctx.from!.id, receiptFileId: media.fileId, receiptUniqueId: media.uniqueId });
      const [paid] = await runtime.payments(user.id);
      const days = Math.round((Date.parse(paid.endDate) - Date.parse(paid.startDate)) / DAY_MS);
      const details = `👤 <b>Usuário:</b> ${mentionUser(user)}\n🆔 <b>ID:</b> ${runtime.userTag(user.id)}\n📅 <b>Início:</b> ${formatDate(paid.startDate)}\n📆 <b>Válida até:</b> ${formatDate(subscriber.expiresAt)}\n`
        + `⏰ <b>Período:</b> ${days} dias (${paid.months} ${paid.months === 1 ? 'mês' : 'meses'})\n💰 <b>Valor pago:</b> ${formatMoney(paid.amount)} (${formatMoney(paid.amount / paid.months)}/mês)\n💳 <b>Pagamento:</b> PIX`;
      // O pagamento já está salvo: daqui em diante uma falha do Telegram só vira aviso.
      const titles = await syncClubMember(user.id).catch(() => null);
      await sendLog(ctx.telegram, runtime, 'subscription', `💳 <b>Assinatura Registrada</b>\n\n${details}\n👮 <b>Registrado por:</b> ${staffName(toUser(ctx.from!))}`,
        undefined, { actorId: ctx.from!.id, targetId: user.id });
      // Um comprovante antigo pode não deixar a assinatura vigente: aí não há o que confirmar.
      const notice = await clubConfirmation(runtime, user.id).catch(() => null);
      const notified = !notice || await sendPrivate(ctx.telegram, user.id, notice.html, notice.markup);
      await replyHtml(ctx, `✅ <b>Assinatura registrada!</b>\n\n${details}${titles?.failed.length ? `\n\n⚠️ Título não aplicado em: ${titles.failed.map(esc).join(', ')}` : ''}${notified ? '' : '\n\nℹ️ A pessoa ainda não iniciou o bot, então não recebeu o aviso.'}`);
    },

    settag: async (ctx, { args, context }) => {
      const user = toUser(ctx.from!);
      if (!context.isSubscriber) return replyHtml(ctx, '❌ <b>Apenas assinantes ativos podem escolher o título.</b>\n\nUse /plano para ver a sua situação ou /pix para assinar.');
      if (!args) return respond(ctx, runtime, 'settag/usage');
      if (args.length > MAX_TITLE) return replyHtml(ctx, `❌ <b>Tag muito longa!</b>\n\nA sua tem ${args.length} caracteres; o máximo é ${MAX_TITLE}.`);
      await runtime.saveClubTag(user.id, args);
      const result = await syncClubMember(user.id);
      await sendLog(ctx.telegram, runtime, 'basic', `🏷️ <b>Nova Tag Definida</b>\n\n👤 <b>Usuário:</b> ${mentionUser(user)}\n🆔 <b>ID:</b> ${runtime.userTag(user.id)}\n🏷️ <b>Tag:</b> <code>${esc(args)}</code>\n\n${titleSummary(result)}`);
      await respond(ctx, runtime, 'settag', { title: esc(args), result: titleSummary(result) });
    },
  };
}

const quotaLines = (rights: ClubRights | null): string => [
  rights?.group.limit ? `📣 <b>Divulgações nos grupos:</b> ${rights.group.available} de ${rights.group.limit}` : '',
  rights?.channel.limit ? `📰 <b>No canal de notícias:</b> ${rights.channel.available} de ${rights.channel.limit}` : '',
].filter(Boolean).join('\n');

/** Planos com preço definido, quando há mais de um para escolher. */
function planLines(plans: ClubPlan[]): string {
  const priced = plans.filter((plan) => plan.monthlyPrice !== null);
  if (priced.length < 2) return '';
  const extras = (plan: ClubPlan) => new Intl.ListFormat('pt-BR').format((plan.quotas ?? []).map(esc));
  return `📦 <b>Planos</b>\n${priced.map((plan) => `• ${esc(plan.name)}: ${formatMoney(plan.monthlyPrice!)}/mês${extras(plan) ? ` (${extras(plan)})` : ''}`).join('\n')}`;
}

