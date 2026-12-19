import { BotRuntime } from '../../core/api/runtime';
import { CashConfig, CashMonth, CashReport, ClubPlan } from '../../core/api/types';
import { MAX_TITLE, titleSummary } from '../../core/telegram/clubTitle';
import { CommandHandler } from '../../core/telegram/commands';
import { commonValues, sendResponse } from '../../core/telegram/customCommands';
import { esc, formatDate, formatMoney, mentionUser, saoPauloNow, splitText } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { keyboard, replyHtml, requirePrivate, sendExtra, toUser } from '../../core/telegram/message';
import { setClubTitle } from './club.access';

const DAY_MS = 86_400_000;
const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const daysLeft = (date: string): number => Math.round((Date.parse(date) - Date.parse(saoPauloNow().date)) / DAY_MS);
const monthName = (month: string): string => `${MONTHS[Number(month.slice(5)) - 1]}/${month.slice(0, 4)}`;

export function clubCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    assinatura: async (ctx, { context }) => {
      if (!await requirePrivate(ctx)) return;
      const subscriber = context.isSubscriber ? (await runtime.subscribers()).find((item) => item.telegramId === ctx.from!.id) : null;
      const rights = subscriber && await runtime.clubRights(ctx.from!.id);
      if (!subscriber) return replyHtml(ctx, '❌ <b>Você não possui assinatura ativa.</b>\n\n💡 Use /pix para ver como assinar.\n📱 Depois, envie o comprovante para um administrador.');
      await replyHtml(ctx, `📋 <b>Sua Assinatura</b>\n\n✅ <b>Status:</b> Ativa\n${rights ? `📦 <b>Plano:</b> ${esc(rights.planName)}\n` : ''}📆 <b>Válida até:</b> ${formatDate(subscriber.expiresAt)}\n⏰ <b>Dias restantes:</b> ${daysLeft(subscriber.expiresAt)}\n💰 <b>Valor mensal:</b> ${formatMoney(subscriber.monthlyAmount)}${subscriber.customTag ? `\n🏷️ <b>Título:</b> ${esc(subscriber.customTag)}` : ''}`
        + (rights?.group.limit ? `\n📣 <b>Divulgações nos grupos:</b> ${rights.group.available} de ${rights.group.limit}` : '')
        + (rights?.channel.limit ? `\n📰 <b>No canal de notícias:</b> ${rights.channel.available} de ${rights.channel.limit}` : ''));
    },

    pix: async (ctx) => {
      if (ctx.chat!.type !== 'private') return replyHtml(ctx, '💰 Use /pix no privado para receber as informações de pagamento!', keyboard([[{ text: '💬 Abrir privado', url: `https://t.me/${ctx.me}` }]]));
      const [config, plans] = await Promise.all([runtime.cashConfig(), runtime.clubPlans()]);
      if (!config.pixKey) return replyHtml(ctx, '⚠️ A chave PIX ainda não foi cadastrada. Fale com um administrador.');
      const months = [3, 6, 12].map((count) => `• ${count} meses = ${formatMoney(count * config.baseValue)}`).join('\n');
      await replyHtml(ctx, `💰 <b>Pagamento via PIX - Clubinho FNBR</b>\n\n💵 <b>Valor mínimo:</b> ${formatMoney(config.baseValue)}/mês\n${planLines(plans)}✨ Valores extras são muito bem-vindos e ajudam a manter o clubinho ativo!\n\n`
        + `📅 <b>Pagamento antecipado:</b>\nVocê pode pagar quantos meses quiser:\n${months}\n\n🔑 <b>Chave PIX:</b>\n<code>${esc(config.pixKey)}</code>\n<i>(Toque para copiar)</i>${config.pixHolder ? `\n👤 <b>Titular:</b> ${esc(config.pixHolder)}` : ''}\n\n`
        + '📝 <b>Após o pagamento:</b>\n1️⃣ Tire um print do comprovante\n2️⃣ Envie para um administrador\n3️⃣ Aguarde a confirmação da sua assinatura\n\n✅ Use /assinatura para ver a sua situação\n📋 Use /regulamento para ver o regulamento');
    },

    caixa: async (ctx, { args, context, message }) => {
      if (!await requirePrivate(ctx)) return;
      if (args && !context.role) return replyHtml(ctx, '❌ Apenas administradores podem ver o histórico.\n\n💡 Use apenas /caixa para ver o mês corrente.');
      const config = await runtime.cashConfig();
      if (!args) {
        const month = saoPauloNow().date.slice(0, 7);
        const cash = await runtime.cash(ctx.from!.id, month);
        const response = await runtime.response('caixa', {
          variant: cash.audience === 'staff' ? 'main' : 'member', values: { ...commonValues(ctx, context), ...cashValues(config, month, cash) } });
        return sendResponse(ctx.telegram, ctx.chat!.id, response, { replyTo: message.message_id });
      }
      const cash = await runtime.cash(ctx.from!.id);
      if (cash.audience !== 'staff') return replyHtml(ctx, '❌ Apenas administradores podem ver o histórico.');
      const report = cashReport(args.toLowerCase(), cash);
      if (!report) return replyHtml(ctx, '❌ <b>Parâmetro inválido!</b>\n\n• <code>/caixa</code> - Caixa do mês corrente\n• <code>/caixa mes</code> - Histórico mensal completo\n• <code>/caixa mes:sorteio</code> - Histórico do caixa de sorteio\n• <code>/caixa mes:comunidade</code> - Histórico do caixa da comunidade\n• <code>/caixa total</code> - Total acumulado\n• <code>/caixa total:detalhe</code> - Total com o detalhe de cada mês');
      for (const part of splitText(report)) await ctx.telegram.sendMessage(ctx.chat!.id, part, sendExtra({}));
    },

    settag: async (ctx, { args, context }) => {
      if (!await requirePrivate(ctx)) return;
      const user = toUser(ctx.from!);
      if (!context.isSubscriber) return replyHtml(ctx, '❌ <b>Apenas assinantes ativos podem escolher o título.</b>\n\nUse /assinatura para ver a sua situação ou /pix para assinar.');
      if (!args) return replyHtml(ctx, '🏷️ <b>Escolha o seu título</b>\n\n<code>/settag SuaTag</code>\n\n<b>Exemplo:</b> <code>/settag Pro Player</code>');
      if (args.length > MAX_TITLE) return replyHtml(ctx, `❌ <b>Tag muito longa!</b>\n\nA sua tem ${args.length} caracteres; o máximo é ${MAX_TITLE}.`);
      await runtime.saveClubTag(user.id, args);
      const result = await setClubTitle(ctx.telegram, runtime, user.id, args);
      await sendLog(ctx.telegram, runtime, 'basic', `🏷️ <b>Nova Tag Definida</b>\n\n👤 <b>Usuário:</b> ${mentionUser(user)}\n🆔 <b>ID:</b> <code>${user.id}</code>\n🏷️ <b>Tag:</b> <code>${esc(args)}</code>\n\n${titleSummary(result)}`);
      await replyHtml(ctx, `✅ <b>Tag definida!</b>\n\n🏷️ <b>Sua tag:</b> ${esc(args)}\n\n${titleSummary(result)}`);
    },
  };
}

/** Planos com preço definido, quando há mais de um para escolher. */
function planLines(plans: ClubPlan[]): string {
  const priced = plans.filter((plan) => plan.monthlyPrice !== null);
  if (priced.length < 2) return '';
  const extras = (plan: ClubPlan) => [plan.groupQuota && `${plan.groupQuota} divulgações nos grupos`, plan.channelQuota && `${plan.channelQuota} no canal de notícias`].filter(Boolean).join(' e ');
  return `\n📦 <b>Planos</b>\n${priced.map((plan) => `• ${esc(plan.name)}: ${formatMoney(plan.monthlyPrice!)}/mês${extras(plan) ? ` (${extras(plan)})` : ''}`).join('\n')}\n\n`;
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
