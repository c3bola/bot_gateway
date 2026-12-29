import { BotRuntime } from '../../core/api/runtime';
import { CashConfig, CashMonth, CashReport, ClubPlan, ClubRights } from '../../core/api/types';
import { clubConfirmation, daysLeft } from '../../core/telegram/clubNotice';
import { MAX_TITLE, syncClubMember, titleSummary } from '../../core/telegram/clubTitle';
import { CommandHandler } from '../../core/telegram/commands';
import { commonValues, respond, sendResponse } from '../../core/telegram/customCommands';
import { esc, formatDate, formatMoney, mentionUser, saoPauloNow, splitText } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { keyboard, mediaOf, repliedMessage, replyHtml, sendExtra, sendPrivate, threadOf, toUser } from '../../core/telegram/message';
import { parsePayment } from './parse';

const DAY_MS = 86_400_000;
const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const monthName = (month: string): string => `${MONTHS[Number(month.slice(5)) - 1]}/${month.slice(0, 4)}`;

const SUB_HELP = '💳 <b>Registrar assinatura</b>\n\nEncaminhe para cá o comprovante enviado pela pessoa e responda a ele com:\n\n• <code>/sub</code> - 30 dias, no valor do plano da pessoa\n• <code>/sub meses#valor</code> - ex.: <code>/sub 3#9</code>\n'
  + '• <code>/sub DD/MM/AAAA#DD/MM/AAAA#valor</code> - ex.: <code>/sub 01/12/2026#31/12/2026#3</code>';

export function clubCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    assinatura: async (ctx) => {
      const subscriber = (await runtime.subscribers()).find((item) => item.telegramId === ctx.from!.id && item.status !== 'Inativo');
      const rights = await runtime.clubRights(ctx.from!.id);
      if (!subscriber && rights) {
        return respond(ctx, runtime, 'assinatura/admin', { quotas: quotaLines(rights) });
      }
      if (!subscriber) return respond(ctx, runtime, 'assinatura/none');
      const upgrades = await runtime.clubUpgrades(ctx.from!.id);
      await respond(ctx, runtime, 'assinatura', {
        status: subscriber.isSuspended ? '⏸️ <b>Status:</b> Benefícios suspensos por uma punição em vigor. Use /atendimento no bot de moderação para pedir revisão.' : '✅ <b>Status:</b> Ativa',
        plan: rights ? esc(rights.planName) : 'Clubinho', expires: formatDate(subscriber.expiresAt), days: daysLeft(subscriber.expiresAt), monthly: formatMoney(subscriber.monthlyAmount),
        title: subscriber.customTag ? `🏷️ <b>Título:</b> ${esc(subscriber.customTag)}` : '', quotas: quotaLines(rights),
        upgrade: upgrades.length ? '⬆️ Quer um plano maior? Veja quanto falta com /upgrade.' : '',
      });
    },

    upgrade: async (ctx) => {
      const [rights, upgrades, config] = await Promise.all([runtime.clubRights(ctx.from!.id), runtime.clubUpgrades(ctx.from!.id), runtime.cashConfig()]);
      if (!rights?.expiresAt) return respond(ctx, runtime, 'upgrade/none');
      const plan = esc(rights.planName);
      if (!upgrades.length) return respond(ctx, runtime, 'upgrade/top', { plan });
      await respond(ctx, runtime, 'upgrade', {
        plan, expires: formatDate(rights.expiresAt), days: daysLeft(rights.expiresAt), pix_key: config.pixKey ? esc(config.pixKey) : 'fale com um administrador',
        holder: config.pixHolder ? `👤 <b>Titular:</b> ${esc(config.pixHolder)}` : '',
        upgrades: upgrades.map((item) => `• <b>${esc(item.planName)}</b>: ${formatMoney(item.price)} agora, e ${formatMoney(item.monthlyPrice)}/mês na renovação`).join('\n'),
      }, keyboard([[{ text: '📝 Cadastro PIX automático', callback_data: 'mp_reg_start' }]]));
    },

    pix: async (ctx) => {
      const [config, plans] = await Promise.all([runtime.cashConfig(), runtime.clubPlans()]);
      if (!config.pixKey) return replyHtml(ctx, '⚠️ A chave PIX ainda não foi cadastrada. Fale com um administrador.');
      const months = [3, 6, 12].map((count) => `• ${count} meses = ${formatMoney(count * config.baseValue)}`).join('\n');
      await respond(ctx, runtime, 'pix', {
        base_value: formatMoney(config.baseValue), plans: planLines(plans), months, pix_key: esc(config.pixKey), holder: config.pixHolder ? `👤 <b>Titular:</b> ${esc(config.pixHolder)}` : '',
      },
        keyboard([[{ text: '📝 Cadastro PIX automático', callback_data: 'mp_reg_start' }]]));
    },

    caixa: async (ctx, { args, context, message }) => {
      if (args && !context.role) return replyHtml(ctx, '❌ Apenas administradores podem ver o histórico.\n\n💡 Use apenas /caixa para ver o mês corrente.');
      const config = await runtime.cashConfig();
      if (!args) {
        const month = saoPauloNow().date.slice(0, 7);
        const cash = await runtime.cash(ctx.from!.id, month);
        const response = await runtime.response('caixa', {
          variant: cash.audience === 'staff' ? 'main' : 'member', values: { ...commonValues(ctx, context), ...cashValues(config, month, cash) } });
        return sendResponse(ctx.telegram, ctx.chat!.id, response, { replyTo: message.message_id, threadId: threadOf(message) });
      }
      const cash = await runtime.cash(ctx.from!.id);
      if (cash.audience !== 'staff') return replyHtml(ctx, '❌ Apenas administradores podem ver o histórico.');
      const report = cashReport(args.toLowerCase(), cash);
      if (!report) return replyHtml(ctx, '❌ <b>Parâmetro inválido!</b>\n\n• <code>/caixa</code> - Caixa do mês corrente\n• <code>/caixa mes</code> - Histórico mensal completo\n• <code>/caixa mes:sorteio</code> - Histórico do caixa de sorteio\n• <code>/caixa mes:comunidade</code> - Histórico do caixa da comunidade\n• <code>/caixa total</code> - Total acumulado\n• <code>/caixa total:detalhe</code> - Total com o detalhe de cada mês');
      for (const part of splitText(report)) await ctx.telegram.sendMessage(ctx.chat!.id, part, sendExtra({ replyTo: message.message_id, threadId: threadOf(message) }));
    },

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
      const details = `👤 <b>Usuário:</b> ${mentionUser(user)}\n🆔 <b>ID:</b> <code>${user.id}</code>\n📅 <b>Início:</b> ${formatDate(paid.startDate)}\n📆 <b>Válida até:</b> ${formatDate(subscriber.expiresAt)}\n`
        + `⏰ <b>Período:</b> ${days} dias (${paid.months} ${paid.months === 1 ? 'mês' : 'meses'})\n💰 <b>Valor pago:</b> ${formatMoney(paid.amount)} (${formatMoney(paid.amount / paid.months)}/mês)\n💳 <b>Pagamento:</b> PIX`;
      // O pagamento já está salvo: daqui em diante uma falha do Telegram só vira aviso.
      const titles = await syncClubMember(user.id).catch(() => null);
      await sendLog(ctx.telegram, runtime, 'subscription', `💳 <b>Assinatura Registrada</b>\n\n${details}\n👮 <b>Registrado por:</b> ${mentionUser(toUser(ctx.from!))}`,
        undefined, { actorId: ctx.from!.id, targetId: user.id });
      // Um comprovante antigo pode não deixar a assinatura vigente: aí não há o que confirmar.
      const notice = await clubConfirmation(runtime, user.id).catch(() => null);
      const notified = !notice || await sendPrivate(ctx.telegram, user.id, notice.html, notice.markup);
      await replyHtml(ctx, `✅ <b>Assinatura registrada!</b>\n\n${details}${titles?.failed.length ? `\n\n⚠️ Título não aplicado em: ${titles.failed.map(esc).join(', ')}` : ''}${notified ? '' : '\n\nℹ️ A pessoa ainda não iniciou o bot, então não recebeu o aviso.'}`);
    },

    settag: async (ctx, { args, context }) => {
      const user = toUser(ctx.from!);
      if (!context.isSubscriber) return replyHtml(ctx, '❌ <b>Apenas assinantes ativos podem escolher o título.</b>\n\nUse /assinatura para ver a sua situação ou /pix para assinar.');
      if (!args) return respond(ctx, runtime, 'settag/usage');
      if (args.length > MAX_TITLE) return replyHtml(ctx, `❌ <b>Tag muito longa!</b>\n\nA sua tem ${args.length} caracteres; o máximo é ${MAX_TITLE}.`);
      await runtime.saveClubTag(user.id, args);
      const result = await syncClubMember(user.id);
      await sendLog(ctx.telegram, runtime, 'basic', `🏷️ <b>Nova Tag Definida</b>\n\n👤 <b>Usuário:</b> ${mentionUser(user)}\n🆔 <b>ID:</b> <code>${user.id}</code>\n🏷️ <b>Tag:</b> <code>${esc(args)}</code>\n\n${titleSummary(result)}`);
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
  const list = new Intl.ListFormat('pt-BR');
  const extras = (plan: ClubPlan) => list.format([
    plan.groupQuota ? `${plan.groupQuota} divulgações nos grupos` : '', plan.channelQuota ? `${plan.channelQuota} no canal de notícias` : '',
    plan.cardQuota && plan.benefits.receberCards ? `${plan.cardQuota} ${plan.cardQuota === 1 ? 'skin' : 'skins'} do Clube por mês no FortCards` : '',
  ].filter(Boolean));
  return `📦 <b>Planos</b>\n${priced.map((plan) => `• ${esc(plan.name)}: ${formatMoney(plan.monthlyPrice!)}/mês${extras(plan) ? ` (${extras(plan)})` : ''}`).join('\n')}`;
}

/** Só a equipe recebe da API a parte da comunidade e o total: para os demais esses valores nem chegam ao texto. */
function cashValues(config: CashConfig, month: string, cash: CashReport): Record<string, string | number> {
  const report = cash.months[0];
  const values = {
    month: monthName(month), base_value: formatMoney(config.baseValue), raffle_income: formatMoney(report?.raffleIncome ?? 0),
    raffle_costs: formatMoney(report?.raffleCosts ?? 0), raffle_balance: formatMoney(report?.raffleBalance ?? 0), subscribers: report?.subscribers ?? 0,
  };
  if (cash.audience !== 'staff') return values;
  const { communityIncome, income } = cash.months[0] ?? { communityIncome: 0, income: 0 };
  return { ...values, community_percent: config.communityPercent, community_income: formatMoney(communityIncome), total_income: formatMoney(income) };
}

function cashReport(option: string, { months, total }: { months: CashMonth[]; total: CashMonth }): string[] | null {
  const raffle = (month: CashMonth) => [`   📥 Entrada: ${formatMoney(month.raffleIncome)}`, `   📤 Custos: ${formatMoney(month.raffleCosts)}`, `   💰 Saldo: ${formatMoney(month.raffleBalance)}`];
  const complete = (month: CashMonth) => [...raffle(month), `   🏘️ Comunidade: ${formatMoney(month.communityIncome)}`, `   📊 Assinaturas: ${month.subscribers}`];
  const history = (title: string, details: (month: CashMonth) => string[]) =>
    [title, '', ...(months.length ? months.map((month) => [`📅 <b>${monthName(month.month)}</b>`, ...details(month), ''].join('\n')) : ['<i>Nenhum histórico disponível.</i>'])];
  const summary = ['💰 <b>Total Acumulado</b>', '', '🎲 <b>Caixa de Sorteio</b>', ...raffle(total), '', '🏘️ <b>Caixa da Comunidade</b>', `   💵 ${formatMoney(total.communityIncome)}`, '',
    `💸 <b>Saldo geral:</b> ${formatMoney(total.raffleBalance + total.communityIncome)}`, `📅 <b>Meses registrados:</b> ${months.length}`, `👥 <b>Assinantes ativos:</b> ${total.subscribers}`];
  switch (option) {
    case 'mes': case 'mês': return history('📊 <b>Histórico Mensal Completo</b>', complete);
    case 'mes:sorteio': case 'mês:sorteio': return history('🎲 <b>Histórico do Caixa de Sorteio</b>', raffle);
    case 'mes:comunidade': case 'mês:comunidade': return history('🏘️ <b>Histórico do Caixa da Comunidade</b>', (month) => [`   💵 ${formatMoney(month.communityIncome)}`]);
    case 'total': return summary;
    case 'total:detalhe': return [...summary, '', ...history('📊 <b>Detalhe por mês</b>', complete)];
    default: return null;
  }
}
