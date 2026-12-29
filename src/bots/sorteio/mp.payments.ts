import { Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { ClubUpgrade, MercadoPagoNotifyPayload, MercadoPagoPlanOption, MercadoPagoUnmatchedPayload } from '../../core/api/types';
import { RunningBot, runningBots } from '../../core/running';
import { clubConfirmation } from '../../core/telegram/clubNotice';
import { syncClubMember } from '../../core/telegram/clubTitle';
import { registerAction } from '../../core/telegram/commands';
import { esc, formatDate, formatMoney, mentionUser } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, editHtml, keyboard, sendExtra, sendPrivate, sleep, toUser, withRetry } from '../../core/telegram/message';
import { monthsText } from './club.upgrade';
import { announceTicket, supportDestinations } from '../guardaoi/support';

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const findSupportBot = (preferredBotId?: string | null): RunningBot | undefined => {
  if (preferredBotId) {
    const exact = runningBots.get(preferredBotId);
    if (exact && exact.kind === 'guardaoi' && exact.status !== 'offline') return exact;
  }
  return [...runningBots.values()]
    .filter((bot) => bot.kind === 'guardaoi' && bot.status !== 'offline')
    .sort((a, b) => Number(a.runtime.isCopy) - Number(b.runtime.isCopy))[0];
};

/** Envia alerta no grupo de atendimento (canal `ticket:adms` ou primeiro `ticket:*` do GuardaOi). */
async function sendSupportGroupAlert(guardaoiBot: RunningBot | undefined, sorteioBot: RunningBot | undefined, html: string): Promise<boolean> {
  if (guardaoiBot) {
    const destinations = await supportDestinations(guardaoiBot.runtime, 'adms').catch(() => []);
    for (const dest of destinations) {
      const sent = await withRetry(() => guardaoiBot.telegraf.telegram.sendMessage(
        dest.chatId,
        html,
        sendExtra({ threadId: dest.threadId ?? undefined }),
      )).catch(() => null);
      if (sent) return true;
    }
  }
  // Sem grupo de atendimento, o aviso vai para o log do Clubinho e não precisa ser repetido.
  if (!sorteioBot) return false;
  return sendLog(sorteioBot.telegraf.telegram, sorteioBot.runtime, 'subscription', html).then(() => true, () => false);
}

function buildPlanMessage(plan: MercadoPagoPlanOption, amountPaid: number): string {
  return `📦 <b>Plano ${esc(plan.planName)}</b> — ${formatMoney(plan.monthlyPrice)}/mês\n\n`
    + `<b>Descrição do plano:</b>\n${esc(plan.description)}\n\n`
    + `💰 <i>Valor pago identificado: ${formatMoney(amountPaid)}</i>\n`
    + 'Escolha abaixo como gostaria de assinar:';
}

function buildUpgradeMessage(upgrades: ClubUpgrade[]): string {
  return `⬆️ <b>Upgrade de plano</b>\n\nEste pagamento também serve para mudar de plano nos meses que você já pagou. A validade da assinatura não muda.\n\n`
    + upgrades.map((item) => `• <b>${esc(item.planName)}</b> por ${monthsText(item.months)}, até ${formatDate(item.endDate)}: ${formatMoney(item.price)}`).join('\n')
    + '\n\n⚠️ O valor inteiro do pagamento é usado no upgrade. Estes são os meses que ele cobre.';
}

function buildPlanButtons(paymentRecordId: string, plan: MercadoPagoPlanOption) {
  // Até 3 opções de meses + 1 botão "Falar com adm" = máximo 4 opções
  const rows = plan.monthOptions.slice(0, 3).map((option) => [
    button(
      `${option.months} ${option.months === 1 ? 'mês' : 'meses'} (${formatMoney(option.totalPrice)})`,
      `mp_pick_${paymentRecordId}_${plan.planId}_${option.months}`,
    ),
  ]);
  rows.push([button('👤 Falar com adm', `mp_adm_${paymentRecordId}`)]);
  return keyboard(rows);
}

/**
 * Acionado pela API quando o webhook do Mercado Pago identifica o usuário de um PIX recebido:
 * 1) Envia alerta no grupo de atendimento.
 * 2) Envia mensagem privada no SorteioFnbrBot com os planos que se encaixam (até 4 planos).
 */
export async function notifyMercadoPagoPix(
  sorteioBot: RunningBot,
  guardaoiBot: RunningBot | undefined,
  payload: MercadoPagoNotifyPayload,
): Promise<{ delivered: boolean; supportAlerted: boolean }> {
  const telegramLabel = `${esc(payload.user.name)}${payload.user.username ? ` (@${esc(payload.user.username)})` : ''}`;
  const alertHtml = `💳 <b>Integração com Mercado Pago iniciada pelo usuário:</b> ${telegramLabel}, ${esc(payload.payerName)}\n`
    + `🆔 <b>Telegram ID:</b> <code>${payload.user.telegramId}</code>\n`
    + `💰 <b>Valor PIX:</b> ${formatMoney(payload.amount)}\n`
    + `🆔 <b>Pagamento MP:</b> <code>${esc(payload.mpPaymentId)}</code>`;

  const supportAlerted = await sendSupportGroupAlert(guardaoiBot, sorteioBot, alertHtml);

  const options = payload.options.slice(0, 4);
  const upgrades = (payload.upgrades ?? []).slice(0, 4);
  if (!options.length && !upgrades.length) {
    const delivered = await sendPrivate(
      sorteioBot.telegraf.telegram,
      payload.user.telegramId,
      `💳 <b>Pagamento PIX detectado!</b>\n\n`
      + `Com base nos seus dados cadastrados, identificamos um pagamento no valor de <b>${formatMoney(payload.amount)}</b>.\n\n`
      + '⚠️ Este valor não se encaixa automaticamente em 1 mês dos planos disponíveis.\n'
      + 'Toque no botão abaixo para falar com um administrador e definir seu plano:',
      keyboard([[button('👤 Falar com adm', `mp_adm_${payload.paymentRecordId}`)]]),
    );
    return { delivered, supportAlerted };
  }

  const headerSent = await sendPrivate(
    sorteioBot.telegraf.telegram,
    payload.user.telegramId,
    `💳 <b>Pagamento PIX detectado!</b>\n\n`
    + `Com base nos seus dados cadastrados, identificamos um pagamento no valor de <b>${formatMoney(payload.amount)}</b>.\n\n`
    + (!options.length ? '👇 Este valor serve para um upgrade do seu plano. ' : `👇 Abaixo estão ${options.length === 1 ? 'a opção de plano disponível' : `as ${options.length} opções de planos disponíveis`} para esse valor. `)
    + 'Escolha a desejada ou toque em <b>Falar com adm</b>:',
  );

  if (!headerSent) {
    await sendSupportGroupAlert(guardaoiBot, sorteioBot, `⚠️ ${telegramLabel} não recebeu as opções no privado (não iniciou ou bloqueou o bot). Registre o pagamento <code>${esc(payload.mpPaymentId)}</code> no painel.`);
    return { delivered: false, supportAlerted };
  }

  for (const plan of options) {
    await sleep(120);
    await sendPrivate(
      sorteioBot.telegraf.telegram,
      payload.user.telegramId,
      buildPlanMessage(plan, payload.amount),
      buildPlanButtons(payload.paymentRecordId, plan),
    );
  }

  if (upgrades.length) {
    await sleep(120);
    await sendPrivate(sorteioBot.telegraf.telegram, payload.user.telegramId, buildUpgradeMessage(upgrades), keyboard([
      ...upgrades.map((item) => [button(`⬆️ ${item.planName} por ${monthsText(item.months)} (${formatMoney(item.price)})`, `mp_up_${payload.paymentRecordId}_${item.planId}_${item.months}`)]),
      [button('👤 Falar com adm', `mp_adm_${payload.paymentRecordId}`)],
    ]));
  }

  return { delivered: true, supportAlerted };
}

/** Alerta no grupo de atendimento quando um PIX chega e não se sabe de quem é. */
export async function notifyMercadoPagoUnmatched(
  guardaoiBot: RunningBot | undefined,
  sorteioBot: RunningBot | undefined,
  payload: MercadoPagoUnmatchedPayload,
): Promise<{ supportAlerted: boolean }> {
  const title = payload.status === 'refunded' ? '↩️ <b>PIX devolvido ou contestado no Mercado Pago</b>' : payload.status === 'ambiguous'
    ? '⚠️ <b>PIX recebido no Mercado Pago com cadastro ambíguo</b>'
    : '⚠️ <b>PIX recebido no Mercado Pago sem usuário identificado</b>';
  const html = `${title}\n\n`
    + `💰 <b>Valor:</b> ${formatMoney(payload.amount)}\n`
    + `🧾 <b>Nome no webhook:</b> ${esc(payload.payerName ?? 'Não informado')}\n`
    + `🪪 <b>CPF no webhook:</b> <code>${esc(payload.payerCpf ?? 'Não informado')}</code>\n`
    + `📧 <b>E-mail no webhook:</b> ${esc(payload.payerEmail ?? 'Não informado')}\n`
    + (payload.payerBank ? `🏦 <b>Banco de origem:</b> ${esc(payload.payerBank)}\n` : '')
    + (payload.endToEndId ? `🔎 <b>ID do Pix no comprovante:</b> <code>${esc(payload.endToEndId)}</code>\n` : '')
    + `🆔 <b>Pagamento MP:</b> <code>${esc(payload.mpPaymentId)}</code>\n`
    + (payload.status === 'refunded'
      ? 'Confira a assinatura desta pessoa em Clubinho VIP: ela não é cancelada automaticamente.'
      : '🏷️ <b>Flag:</b> A definir plano. A pessoa pode liberar sozinha informando o ID do Pix no bot ou no site; se precisar, resolva no painel, em Clubinho → Pagamentos.');

  const supportAlerted = await sendSupportGroupAlert(guardaoiBot, sorteioBot, html);
  return { supportAlerted };
}

export function registerMercadoPagoPaymentButtons(bot: Telegraf, runtime: BotRuntime): void {
  // Escolha automática de um plano + quantidade de meses
  registerAction(bot, runtime, new RegExp(`^mp_pick_(${UUID_PATTERN})_(\\d+)_(\\d+)$`, 'i'), 'community', async (ctx, [, paymentId, planIdRaw, monthsRaw]) => {
    const user = toUser(ctx.from!);
    const result = await runtime.chooseMercadoPagoPlan(paymentId, user.id, Number(planIdRaw), Number(monthsRaw));
    const titles = await syncClubMember(user.id).catch(() => null);
    const details = [`🗓️ <b>Período:</b> ${result.months} ${result.months === 1 ? 'mês' : 'meses'}`, '🤖 <b>Registro:</b> Automático (Mercado Pago)',
      ...(titles?.failed.length ? [`⚠️ <b>Título não aplicado em:</b> ${titles.failed.map(esc).join(', ')}`] : [])];
    const notice = await clubConfirmation(runtime, user.id, details).catch(() => null);

    await editHtml(
      ctx,
      notice?.html ?? `✅ <b>Assinatura confirmada automaticamente!</b>\n\n`
      + `📦 <b>Plano:</b> ${esc(result.planName)}\n`
      + `⏰ <b>Período:</b> ${result.months} ${result.months === 1 ? 'mês' : 'meses'}\n`
      + `📆 <b>Válida até:</b> ${formatDate(result.subscriber.expiresAt)}\n`
      + `💰 <b>Valor pago:</b> ${formatMoney(result.amount)}\n`
      + `🤖 <b>Registro:</b> Automático (Mercado Pago)\n\n`
      + '🏷️ Use /settag para escolher seu título e /assinatura para consultar seus benefícios.'
      + (titles?.failed.length ? `\n\n⚠️ Não foi possível aplicar o título em: ${titles.failed.map(esc).join(', ')}` : ''),
      notice?.markup,
    );

    await sendLog(
      ctx.telegram,
      runtime,
      'subscription',
      `🤖 <b>Assinatura Registrada Automaticamente (Mercado Pago)</b>\n\n`
      + `👤 <b>Usuário:</b> ${mentionUser(user)}\n`
      + `🆔 <b>ID:</b> <code>${user.id}</code>\n`
      + `📦 <b>Plano:</b> ${esc(result.planName)}\n`
      + `⏰ <b>Período:</b> ${result.months} ${result.months === 1 ? 'mês' : 'meses'} (até ${formatDate(result.subscriber.expiresAt)})\n`
      + `💰 <b>Valor pago:</b> ${formatMoney(result.amount)}\n`
      + `🆔 <b>Pagamento MP:</b> <code>${esc(result.mpPaymentId)}</code>`,
      undefined,
      { outcome: 'applied', actorId: user.id, targetId: user.id, reference: result.mpPaymentId },
    );
  });

  // Upgrade: troca o plano pelos meses escolhidos, sem mudar a validade. Os botões antigos não têm os meses e valem para tudo o que falta.
  registerAction(bot, runtime, new RegExp(`^mp_up_(${UUID_PATTERN})_(\\d+)(?:_(\\d+))?$`, 'i'), 'community', async (ctx, [, paymentId, planIdRaw, monthsRaw]) => {
    const user = toUser(ctx.from!);
    const result = await runtime.upgradeWithMercadoPago(paymentId, user.id, Number(planIdRaw), monthsRaw ? Number(monthsRaw) : undefined);
    await syncClubMember(user.id).catch(() => null);
    const notice = await clubConfirmation(runtime, user.id, ['🤖 <b>Registro:</b> Automático (Mercado Pago)']).catch(() => null);
    await editHtml(ctx, notice?.html ?? `⬆️ <b>Upgrade feito!</b>\n\n📦 <b>Plano:</b> ${esc(result.planName)}\n📆 <b>Válida até:</b> ${formatDate(result.endDate)}\n💰 <b>Valor pago:</b> ${formatMoney(result.amount)}`, notice?.markup);
    await sendLog(ctx.telegram, runtime, 'subscription',
      `⬆️ <b>Upgrade de Plano (Mercado Pago)</b>\n\n👤 <b>Usuário:</b> ${mentionUser(user)}\n🆔 <b>ID:</b> <code>${user.id}</code>\n📦 <b>Novo plano:</b> ${esc(result.planName)}\n`
      + `📆 <b>Válida até:</b> ${formatDate(result.endDate)}\n💰 <b>Valor pago:</b> ${formatMoney(result.amount)}\n🆔 <b>Pagamento MP:</b> <code>${esc(result.mpPaymentId)}</code>`,
      undefined, { outcome: 'applied', actorId: user.id, targetId: user.id, reference: result.mpPaymentId });
  });

  // Botão "Falar com adm" -> flag "a definir plano" + abertura do ticket no fluxo de atendimento existente
  registerAction(bot, runtime, new RegExp(`^mp_adm_(${UUID_PATTERN})$`, 'i'), 'community', async (ctx, [, paymentId]) => {
    const user = toUser(ctx.from!);
    const result = await runtime.requestMercadoPagoSupport(paymentId, user.id);
    const ticketTag = `#${result.ticket.id.toUpperCase()}`;
    const pixInfo = `💳 <b>Pagamento PIX (Mercado Pago) — Flag: A definir plano</b>\n`
      + `💰 <b>Valor:</b> ${formatMoney(result.amount)}\n`
      + `🧾 <b>Nome no webhook:</b> ${esc(result.payerName ?? 'Não informado')}\n`
      + `🆔 <b>Pagamento MP:</b> <code>${esc(result.mpPaymentId)}</code>`;

    const supportBot = findSupportBot(result.supportBotId);
    if (supportBot) {
      if (result.ticketCreated || !result.ticket.serviceChatId) {
        await announceTicket(supportBot.telegraf.telegram, supportBot.runtime, result.ticket, user, pixInfo).catch((error) => {
          console.warn('[MercadoPago] Falha ao anunciar ticket no grupo de atendimento:', error instanceof Error ? error.message : error);
        });
      } else {
        await withRetry(() => supportBot.telegraf.telegram.sendMessage(
          result.ticket.serviceChatId!,
          `💬 <b>Atualização do Ticket ${ticketTag}</b>\n\n${pixInfo}`,
          sendExtra({ threadId: result.ticket.serviceThreadId ?? undefined, replyTo: result.ticket.serviceMessageId ?? undefined }),
        )).catch(() => undefined);
      }

      // Inicia o processo de atendimento no privado do bot de atendimento (se o usuário já tiver iniciado o GuardaOi)
      await sendPrivate(
        supportBot.telegraf.telegram,
        user.id,
        `🎫 <b>Atendimento ${ticketTag} aberto!</b>\n\n`
        + `Recebemos sua solicitação referente ao pagamento PIX de <b>${formatMoney(result.amount)}</b> (status: <b>A definir plano</b>).\n\n`
        + '💬 Escreva aqui o que deseja combinar com a equipe: suas mensagens já serão encaminhadas para os administradores.',
      ).catch(() => undefined);
    }

    const supportUrl = `https://t.me/${result.supportBotUsername}`;
    await editHtml(
      ctx,
      `🎫 <b>Atendimento aberto com a equipe!</b>\n\n`
      + `🆔 <b>Ticket:</b> ${ticketTag}\n`
      + `💰 <b>Pagamento PIX:</b> ${formatMoney(result.amount)}\n`
      + `🏷️ <b>Situação do pagamento:</b> A definir plano\n\n`
      + `💬 Toque no botão abaixo para continuar o atendimento no @${esc(result.supportBotUsername)} e combinar seu plano com os administradores:`,
      keyboard([[{ text: `💬 Ir para o atendimento (@${result.supportBotUsername})`, url: supportUrl }]]),
    );
  });
}
