import { BotRuntime } from '../../core/api/runtime';
import { CashConfig, CashMonth } from '../../core/api/types';
import { MAX_TITLE, titleSummary } from '../../core/telegram/clubTitle';
import { CommandHandler } from '../../core/telegram/commands';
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
      if (!subscriber) return replyHtml(ctx, '❌ <b>Você não possui assinatura ativa.</b>\n\n💡 Use /pix para ver como assinar.\n📱 Depois, envie o comprovante para um administrador.');
      await replyHtml(ctx, `📋 <b>Sua Assinatura</b>\n\n✅ <b>Status:</b> Ativa\n📆 <b>Válida até:</b> ${formatDate(subscriber.expiresAt)}\n⏰ <b>Dias restantes:</b> ${daysLeft(subscriber.expiresAt)}\n💰 <b>Valor mensal:</b> ${formatMoney(subscriber.monthlyAmount)}${subscriber.customTag ? `\n🏷️ <b>Título:</b> ${esc(subscriber.customTag)}` : ''}`);
    },

    pix: async (ctx) => {
      if (ctx.chat!.type !== 'private') return replyHtml(ctx, '💰 Use /pix no privado para receber as informações de pagamento!', keyboard([[{ text: '💬 Abrir privado', url: `https://t.me/${ctx.me}` }]]));
      const config = await runtime.cashConfig();
      if (!config.pixKey) return replyHtml(ctx, '⚠️ A chave PIX ainda não foi cadastrada. Fale com um administrador.');
      const months = [3, 6, 12].map((count) => `• ${count} meses = ${formatMoney(count * config.baseValue)}`).join('\n');
      await replyHtml(ctx, `💰 <b>Pagamento via PIX - Clubinho FNBR</b>\n\n💵 <b>Valor mínimo:</b> ${formatMoney(config.baseValue)}/mês\n✨ Valores extras são muito bem-vindos e ajudam a manter o clubinho ativo!\n\n`
        + `📅 <b>Pagamento antecipado:</b>\nVocê pode pagar quantos meses quiser:\n${months}\n\n🔑 <b>Chave PIX:</b>\n<code>${esc(config.pixKey)}</code>\n<i>(Toque para copiar)</i>${config.pixHolder ? `\n👤 <b>Titular:</b> ${esc(config.pixHolder)}` : ''}\n\n`
        + '📝 <b>Após o pagamento:</b>\n1️⃣ Tire um print do comprovante\n2️⃣ Envie para um administrador\n3️⃣ Aguarde a confirmação da sua assinatura\n\n✅ Use /assinatura para ver a sua situação\n📋 Use /regulamento para ver o regulamento');
    },

    caixa: async (ctx, { args, context }) => {
      if (!await requirePrivate(ctx)) return;
      if (args && !context.role) return replyHtml(ctx, '❌ Apenas administradores podem ver o histórico.\n\n💡 Use apenas /caixa para ver o mês corrente.');
      const config = await runtime.cashConfig();
      if (!args) {
        const { months: [current] } = await runtime.cash(saoPauloNow().date.slice(0, 7));
        return replyHtml(ctx, currentMonth(config, current ?? { month: saoPauloNow().date.slice(0, 7), subscribers: 0, income: 0, raffleIncome: 0, raffleCosts: 0, raffleBalance: 0, communityIncome: 0 }));
      }
      const report = cashReport(args.toLowerCase(), await runtime.cash());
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

function currentMonth(config: CashConfig, month: CashMonth): string {
  return `💰 <b>Caixa do Mês</b>\n📅 <b>Período:</b> ${monthName(month.month)}\n⚙️ <b>Valor base:</b> ${formatMoney(config.baseValue)}/mês\n\n`
    + `🎲 <b>Caixa de Sorteio (${config.rafflePercent}%)</b>\n📥 Entrada: ${formatMoney(month.raffleIncome)}\n📤 Sorteios: ${formatMoney(month.raffleCosts)}\n💵 Saldo: ${formatMoney(month.raffleBalance)}\n📊 ${month.subscribers} assinatura(s) ativa(s)\n\n`
    + `🏘️ <b>Caixa da Comunidade (${config.communityPercent}%)</b>\n💵 ${formatMoney(month.communityIncome)}\n\n💰 <b>Total arrecadado:</b> ${formatMoney(month.income)}`;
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
