import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { CashConfig, CashMonth, Subscriber, TelegramUser } from '../../core/api/types';
import { isClubAdmin, MAX_TITLE, TitleResult, titleSummary } from '../../core/telegram/clubTitle';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { esc, formatDate, formatMoney, mention, mentionPerson, mentionUser, saoPauloNow, splitText } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, editHtml, IncomingMessage, keyboard, mediaOf, replyHtml, requirePrivate, sendExtra, sendPrivate, sleep, toUser, withRetry } from '../../core/telegram/message';
import { runInBackground } from './background';
import { grantClubAccess, revokeClubAccess, revokeSubscription, revokeTitle, setClubTitle } from './club.access';
import { parseMoney, parsePayment } from './parse';

const DAY_MS = 86_400_000;
/** Intervalo entre pessoas nas sincronizações, para não passar dos limites do Telegram. */
const SYNC_INTERVAL_MS = 500;
const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const STATUS: Record<string, { matches: (status: Subscriber['status']) => boolean; label: string; icon: string }> = {
  active: { matches: (status) => status === 'Ativo', label: 'Ativas', icon: '✅' },
  expiring: { matches: (status) => status === 'Expirando', label: 'Vencendo', icon: '⏳' },
  expired: { matches: (status) => status === 'Inativo', label: 'Encerradas', icon: '⏰' },
};
const CASH_FIELDS = { baseValue: 'Valor base', rafflePercent: 'Percentual do sorteio', communityPercent: 'Percentual da comunidade' } as const;

const daysLeft = (date: string): number => Math.round((Date.parse(date) - Date.parse(saoPauloNow().date)) / DAY_MS);
const monthName = (month: string): string => `${MONTHS[Number(month.slice(5)) - 1]}/${month.slice(0, 4)}`;
const statusKeyboard = () => keyboard([Object.entries(STATUS).map(([key, { label, icon }]) => button(`${icon} ${label}`, `assinaturas_status_${key}`))]);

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

    sub: async (ctx, { args, message }) => {
      if (!await requirePrivate(ctx)) return;
      const replied = message.reply_to_message;
      if (!replied) return replyHtml(ctx, SUB_HELP);
      const origin = replied.forward_origin;
      if (!origin) return replyHtml(ctx, '❌ A mensagem respondida deve ser encaminhada do assinante.\n\n💡 Ele envia o comprovante para você, e você encaminha para este chat.');
      if (!origin.sender_user) return replyHtml(ctx, '❌ <b>Não foi possível identificar o usuário.</b>\n\n⚠️ A privacidade dele esconde o perfil nas mensagens encaminhadas. Peça para liberar em <i>Configurações → Privacidade → Mensagens encaminhadas</i>, ou registre o pagamento pelo painel.');
      const receipt = mediaOf(replied);
      if (!receipt || !['photo', 'document'].includes(receipt.type)) return replyHtml(ctx, '❌ A mensagem deve conter uma imagem ou arquivo (comprovante).');
      const payment = parsePayment(args);
      if (!payment) return replyHtml(ctx, `❌ <b>Formato inválido!</b>\n\n${SUB_HELP}`);

      const user = toUser(origin.sender_user);
      const subscriber = await runtime.registerPayment({ user, requestedBy: ctx.from!.id, ...payment, receiptFileId: receipt.fileId, receiptUniqueId: receipt.uniqueId });
      const result = await grantClubAccess(ctx.telegram, runtime, subscriber);
      const period = `📅 <b>Início:</b> ${formatDate(subscriber.startedAt)}\n📆 <b>Válida até:</b> ${formatDate(subscriber.expiresAt)}\n⏰ <b>Dias restantes:</b> ${daysLeft(subscriber.expiresAt)}`;
      const details = `👤 <b>Usuário:</b> ${mentionUser(user)}\n🆔 <b>ID:</b> <code>${user.id}</code>\n${period}\n💵 <b>Valor/mês:</b> ${formatMoney(subscriber.monthlyAmount)}\n📎 <b>Comprovante:</b> salvo`;
      const notified = await sendPrivate(ctx.telegram, user.id, `🎉 <b>Sua assinatura foi ativada!</b>\n\n${period}\n\n✨ Agora você pode participar de todos os sorteios do Clubinho FNBR!\n\n💡 Use /assinatura para ver a sua situação e /settag para escolher o seu título.`);
      await sendLog(ctx.telegram, runtime, 'subscription', `✅ <b>Assinatura Registrada</b>\n\n${details}\n👮 <b>Registrado por:</b> ${mentionUser(toUser(ctx.from!))}\n\n${titleSummary(result)}`);
      await replyHtml(ctx, `✅ <b>Assinatura registrada com sucesso!</b>\n\n${details}\n\n🏷️ <b>Título</b>\n${titleSummary(result)}${notified ? '' : '\n\n⚠️ Não consegui avisar a pessoa no privado: ela ainda não iniciou conversa comigo.'}`);
    },

    assinaturas: async (ctx, { args }) => {
      if (!await requirePrivate(ctx)) return;
      if (!args) return replyHtml(ctx, '📋 <b>Assinaturas</b>\n\nEscolha a situação ou use <code>/assinaturas ID</code> para ver o histórico de uma pessoa.', statusKeyboard());
      const userId = Number(args);
      if (!Number.isSafeInteger(userId) || userId <= 0) return replyHtml(ctx, '❌ ID inválido. Exemplo: <code>/assinaturas 123456789</code>');
      const [subscriber, payments] = [(await runtime.subscribers()).find((item) => item.telegramId === userId), await runtime.payments(userId)];
      if (!subscriber) return replyHtml(ctx, `📋 <b>Histórico de Assinaturas</b>\n\n❌ Nenhuma assinatura encontrada para o ID <code>${userId}</code>.`);
      const lines = payments.map((payment, index) => `<b>${index + 1}.</b> ${formatDate(payment.startDate)} a ${formatDate(payment.endDate)}\n   💰 ${formatMoney(payment.amount)} (${payment.months} ${payment.months === 1 ? 'mês' : 'meses'}) · 💳 ${esc(payment.paymentMethod)}\n   📌 Registrado em ${formatDate(payment.paidAt)}`);
      for (const part of splitText(['📋 <b>Histórico de Assinaturas</b>', '', `👤 ${mentionPerson(subscriber)} · <code>${userId}</code>`, `📊 <b>Situação:</b> ${subscriber.status} · até ${formatDate(subscriber.expiresAt)}`, '', ...lines])) {
        await ctx.telegram.sendMessage(ctx.chat!.id, part, sendExtra({}));
      }
    },

    suspend: async (ctx, { args, message }) => {
      if (!await requirePrivate(ctx)) return;
      const target = targetOf(message, args);
      if (!target) return replyHtml(ctx, '❌ <b>Uso incorreto!</b>\n\n• <code>/suspend ID [motivo]</code>\n• <code>/suspend [motivo]</code> respondendo a uma mensagem encaminhada da pessoa\n\n<b>Exemplo:</b> <code>/suspend 123456789 Violação de regras</code>');
      const reason = target.rest || 'Não informado';
      const subscriber = await runtime.cancelSubscription(target.id, target.rest || undefined);
      const result = await revokeSubscription(ctx.telegram, runtime, subscriber.subscriptionId, target.id);
      const details = `👤 <b>Usuário:</b> ${mentionPerson(subscriber)}\n🆔 <b>ID:</b> <code>${target.id}</code>\n📝 <b>Motivo:</b> ${esc(reason)}`;
      await sendPrivate(ctx.telegram, target.id, `🚫 <b>Sua assinatura foi suspensa</b>\n\n📝 <b>Motivo:</b> ${esc(reason)}\n\nSe você acredita que isso é um erro, entre em contato com um administrador.`);
      await sendLog(ctx.telegram, runtime, 'subscription', `🚫 <b>Assinatura Suspensa</b>\n\n${details}\n👮 <b>Por:</b> ${mentionUser(toUser(ctx.from!))}\n\n${titleSummary(result)}`);
      await replyHtml(ctx, `✅ <b>Assinatura suspensa!</b>\n\n${details}\n\n${titleSummary(result)}`);
    },

    setbase: async (ctx, { args, context }) => {
      if (!await requirePrivate(ctx)) return;
      if (context.role === 'moderator') return replyHtml(ctx, '❌ Moderadores não podem alterar os valores do caixa.');
      const before = await runtime.cashConfig();
      const [name, input] = args.split(/\s+/);
      const field = (Object.keys(CASH_FIELDS) as (keyof typeof CASH_FIELDS)[]).find((key) => key.toLowerCase() === name.toLowerCase());
      const value = input ? parseMoney(input.replace('%', '')) : null;
      if (!field || value === null) {
        return replyHtml(ctx, `⚙️ <b>Valores do Caixa</b>\n\n💵 <b>Valor base:</b> ${formatMoney(before.baseValue)}/mês\n🎲 <b>Sorteio:</b> ${before.rafflePercent}%\n🏘️ <b>Comunidade:</b> ${before.communityPercent}%\n\n📝 <b>Para alterar:</b>\n<code>/setbase baseValue 3,50</code>\n<code>/setbase rafflePercent 65</code>\n<code>/setbase communityPercent 35</code>\n\n💡 Os dois percentuais sempre somam 100: alterar um ajusta o outro.`);
      }
      const after = await runtime.setCashValue(field, value);
      const show = (config: CashConfig) => field === 'baseValue' ? formatMoney(config.baseValue) : `sorteio ${config.rafflePercent}% · comunidade ${config.communityPercent}%`;
      const change = `⚙️ <b>${CASH_FIELDS[field]}</b>\n📊 <b>Antes:</b> ${show(before)}\n📈 <b>Agora:</b> ${show(after)}`;
      await sendLog(ctx.telegram, runtime, 'settings', `🔧 <b>Configuração alterada</b>\n\n${change}\n👮 <b>Por:</b> ${mentionUser(toUser(ctx.from!))}`);
      await replyHtml(ctx, `✅ <b>Configuração atualizada!</b>\n\n${change}`);
    },

    sincronizarsub: async (ctx) => {
      await replyHtml(ctx, '🔄 <b>Sincronizando assinaturas...</b>\n\n⏳ Pode levar alguns minutos. Envio o resumo no final.');
      runInBackground('sincronizar assinaturas', async () => {
        const totals = { granted: 0, revoked: 0, failed: 0 };
        for (const subscriber of await runtime.subscribers()) {
          if (!subscriber.telegramId) continue;
          const isActive = subscriber.status !== 'Inativo';
          const result = isActive ? await grantClubAccess(ctx.telegram, runtime, subscriber) : await revokeClubAccess(ctx.telegram, runtime, subscriber.telegramId);
          if (result.updated.length) totals[isActive ? 'granted' : 'revoked']++;
          if (result.failed.length) totals.failed++;
          if (result.updated.length || result.failed.length) {
            await sendLog(ctx.telegram, runtime, 'subscription', `${isActive ? '✅ <b>Título sincronizado</b>' : '❌ <b>Acesso removido</b>'}\n\n👤 ${mentionPerson(subscriber)} · <code>${subscriber.telegramId}</code>\n📆 <b>Vencimento:</b> ${formatDate(subscriber.expiresAt)}\n\n${titleSummary(result)}`);
          }
          await sleep(SYNC_INTERVAL_MS);
        }
        await replyHtml(ctx, `✅ <b>Sincronização concluída!</b>\n\n⬆️ <b>Títulos aplicados:</b> ${totals.granted}\n⬇️ <b>Acessos removidos:</b> ${totals.revoked}\n❌ <b>Com falha:</b> ${totals.failed}`);
      });
    },

    revogesub: async (ctx) => {
      await replyHtml(ctx, '🔄 <b>Removendo os títulos do Clubinho...</b>\n\n⏳ Pode levar alguns minutos. Envio o resumo no final.');
      runInBackground('revogar títulos', async () => {
        const people = new Map<number, TelegramUser>();
        for (const group of await runtime.groups()) {
          if (group.isVip) continue;
          const admins = await withRetry(() => ctx.telegram.getChatAdministrators(group.chatId)).catch(() => []);
          for (const admin of admins) if (isClubAdmin(admin) && !admin.user.is_bot) people.set(admin.user.id, toUser(admin.user));
        }
        const total: TitleResult = { updated: [], failed: [] };
        for (const user of people.values()) {
          const result = await revokeTitle(ctx.telegram, runtime, user.id);
          total[result.failed.length ? 'failed' : 'updated'].push(mentionUser(user));
          await sleep(SYNC_INTERVAL_MS);
        }
        await sendLog(ctx.telegram, runtime, 'subscription', `🔓 <b>Títulos do Clubinho removidos</b>\n\n${[...total.updated, ...total.failed.map((name) => `❌ ${name}`)].slice(0, 80).join('\n') || '<i>Ninguém tinha título.</i>'}\n\n👮 <b>Por:</b> ${mention(ctx.from!.id, ctx.from!.first_name)}`);
        await replyHtml(ctx, `✅ <b>Revogação concluída!</b>\n\n🔓 <b>Removidos:</b> ${total.updated.length}\n❌ <b>Com falha:</b> ${total.failed.length}\n\n💡 As assinaturas não mudaram. Use /sincronizarsub para devolver os títulos.`);
      });
    },
  };
}

export function registerClubButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^assinaturas_status_(active|expiring|expired)$/, 'admin', async (ctx, [, key]) => {
    const { matches, label, icon } = STATUS[key];
    const subscribers = (await runtime.subscribers()).filter((subscriber) => matches(subscriber.status));
    const lines = subscribers.map((subscriber) => `• ${mentionPerson(subscriber)}${subscriber.username ? ` (@${esc(subscriber.username)})` : ''}\n   <code>${subscriber.telegramId ?? '-'}</code> · até ${formatDate(subscriber.expiresAt)}${key === 'expired' ? '' : ` (${daysLeft(subscriber.expiresAt)} dias)`} · ${formatMoney(subscriber.monthlyAmount)}/mês`);
    const [first, ...rest] = splitText([`${icon} <b>Assinaturas ${label.toLowerCase()}</b> (${subscribers.length})`, '', ...(lines.length ? lines : ['<i>Nenhuma assinatura nesta situação.</i>'])]);
    await editHtml(ctx, first, statusKeyboard());
    for (const part of rest) await ctx.telegram.sendMessage(ctx.chat!.id, part, sendExtra({}));
  });
}

const SUB_HELP = '📝 <b>Responda ao comprovante encaminhado do assinante:</b>\n\n• <code>/sub</code> - 1 mês pelo valor base\n• <code>/sub 3#9</code> - 3 meses, R$ 9,00 no total\n• <code>/sub 01/12/2026#31/12/2026#50</code> - período e valor escolhidos\n\n💡 Se a assinatura ainda estiver válida, os meses são somados ao fim dela.';

/** ID nos argumentos ou autor da mensagem respondida (no privado, a encaminhada). */
function targetOf(message: IncomingMessage, args: string): { id: number; rest: string } | null {
  const author = message.reply_to_message?.forward_origin?.sender_user;
  if (author) return { id: author.id, rest: args };
  const match = /^(\d{5,15})(?:\s+([\s\S]+))?$/.exec(args);
  return match ? { id: Number(match[1]), rest: match[2] ?? '' } : null;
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
