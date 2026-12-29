import { Context, Telegraf } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import { BotRuntime } from '../../core/api/runtime';
import { CashConfig, ClubRights, ClubUpgrade, UpgradeOrder } from '../../core/api/types';
import { daysLeft } from '../../core/telegram/clubNotice';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { commonValues, respond } from '../../core/telegram/customCommands';
import { esc, formatDate, formatMoney, saoPauloNow } from '../../core/telegram/html';
import { button, editHtml, keyboard } from '../../core/telegram/message';

/** Depois disso a lista de meses fica ilegível no celular; o total que falta sempre aparece. */
const MAX_PERIODS = 11;

export const monthsText = (count: number): string => `${count} ${count === 1 ? 'mês' : 'meses'}`;

/** `Elite até 10/03/2027, depois Clubinho até 10/06/2027`. Vazio com um plano só. */
export const scheduleText = (schedule: ClubRights['schedule'] = []): string =>
  schedule.length > 1 ? `🗓️ <b>Nos meses pagos:</b> ${schedule.map(({ planName, until }) => `${esc(planName)} até ${formatDate(until)}`).join(', depois ')}` : '';

export function monthsKeyboard({ planId, periods }: ClubUpgrade): InlineKeyboardMarkup {
  const shown = periods.length > MAX_PERIODS + 1 ? [...periods.slice(0, MAX_PERIODS), periods.at(-1)!] : periods;
  const buttons = shown.map(({ months, price }) => button(`${monthsText(months)} · ${formatMoney(price)}`, `up_months_${planId}_${months}`));
  const rows = Array.from({ length: Math.ceil(buttons.length / 2) }, (_, row) => buttons.slice(row * 2, row * 2 + 2));
  return keyboard([...rows, [button('⬅️ Voltar', 'up_list')]]);
}

const plansKeyboard = (upgrades: ClubUpgrade[]): InlineKeyboardMarkup =>
  keyboard(upgrades.map(({ planId, planName }) => [button(`⬆️ ${planName}`, `up_plan_${planId}`)]));

const orderKeyboard = keyboard([[button('🤖 Já paguei: informar o PIX', 'mp_reg_start')], [button('✏️ Escolher outro', 'up_list'), button('❌ Cancelar pedido', 'up_cancel')]]);

const orderValues = (order: UpgradeOrder, config: CashConfig) => ({
  plan: esc(order.planName), months: monthsText(order.months), price: formatMoney(order.price), pix_key: config.pixKey ? esc(config.pixKey) : 'fale com um administrador',
  holder: config.pixHolder ? `👤 <b>Titular:</b> ${esc(config.pixHolder)}` : '', expires: formatDate(saoPauloNow(new Date(order.expiresAt)).date),
});

const listValues = (rights: ClubRights, upgrades: ClubUpgrade[]) => ({
  plan: esc(rights.planName), expires: formatDate(rights.expiresAt!), days: daysLeft(rights.expiresAt!), schedule: scheduleText(rights.schedule),
  upgrades: upgrades.map(({ planName, periods }) => `• <b>${esc(planName)}</b>: a partir de ${formatMoney(periods[0].price)} por ${monthsText(periods[0].months)}`).join('\n'),
});

/** `/upgrade`: com um pedido aberto, mostra como pagar; sem ele, os planos maiores. */
export const upgradeCommand = (runtime: BotRuntime): CommandHandler => async (ctx) => {
  const [rights, { upgrades, order }, config] = await Promise.all([runtime.clubRights(ctx.from!.id), runtime.clubUpgrades(ctx.from!.id), runtime.cashConfig()]);
  if (!rights?.expiresAt) return respond(ctx, runtime, 'upgrade/none');
  if (order) return respond(ctx, runtime, 'upgrade/order', orderValues(order, config), orderKeyboard);
  if (!upgrades.length) return respond(ctx, runtime, 'upgrade/top', { plan: esc(rights.planName) });
  await respond(ctx, runtime, 'upgrade', listValues(rights, upgrades), plansKeyboard(upgrades));
};

/** Plano, meses e confirmação do valor, sempre na mesma mensagem. Os preços são lidos de novo a cada passo, porque caem com os dias. */
export function registerUpgradeButtons(bot: Telegraf, runtime: BotRuntime): void {
  const edit = async (ctx: Context, variant: string, values: Record<string, string | number>, markup?: InlineKeyboardMarkup) => {
    const response = await runtime.response('upgrade', { variant, values: { ...commonValues(ctx), ...values } });
    await editHtml(ctx, response.text, markup || response.buttons.length ? keyboard([...markup?.inline_keyboard ?? [], ...response.buttons]) : undefined);
  };
  const list = async (ctx: Context) => {
    const [rights, { upgrades }] = await Promise.all([runtime.clubRights(ctx.from!.id), runtime.clubUpgrades(ctx.from!.id)]);
    if (!rights?.expiresAt) return edit(ctx, 'none', {});
    if (!upgrades.length) return edit(ctx, 'top', { plan: esc(rights.planName) });
    await edit(ctx, 'main', listValues(rights, upgrades), plansKeyboard(upgrades));
  };
  const find = async (ctx: Context, planId: number) => (await runtime.clubUpgrades(ctx.from!.id)).upgrades.find((item) => item.planId === planId);

  registerAction(bot, runtime, /^up_list$/, 'community', list);

  registerAction(bot, runtime, /^up_plan_(\d+)$/, 'community', async (ctx, [, planId]) => {
    const upgrade = await find(ctx, Number(planId));
    if (!upgrade) return list(ctx);
    await edit(ctx, 'months', { new_plan: esc(upgrade.planName), monthly: formatMoney(upgrade.monthlyPrice) }, monthsKeyboard(upgrade));
  });

  registerAction(bot, runtime, /^up_months_(\d+)_(\d+)$/, 'community', async (ctx, [, planId, months]) => {
    const upgrade = await find(ctx, Number(planId));
    const period = upgrade?.periods.find((item) => item.months === Number(months));
    if (!upgrade || !period) return list(ctx);
    const isAll = period.months === upgrade.periods.at(-1)!.months;
    await edit(ctx, 'confirm', {
      new_plan: esc(upgrade.planName), months: monthsText(period.months), days: period.days, until: formatDate(period.endDate), price: formatMoney(period.price),
      after: isAll ? 'ℹ️ É todo o tempo que falta na sua assinatura.' : 'ℹ️ Depois disso, os meses que você já pagou continuam no plano de antes.',
    }, keyboard([[button('✅ Confirmar e ver o PIX', `up_ok_${planId}_${months}`)], [button('⬅️ Voltar', `up_plan_${planId}`)]]));
  });

  registerAction(bot, runtime, /^up_ok_(\d+)_(\d+)$/, 'community', async (ctx, [, planId, months]) => {
    const [order, config] = await Promise.all([runtime.orderClubUpgrade(ctx.from!.id, Number(planId), Number(months)), runtime.cashConfig()]);
    await edit(ctx, 'order', orderValues(order, config), orderKeyboard);
  });

  registerAction(bot, runtime, /^up_cancel$/, 'community', async (ctx) => {
    await runtime.cancelClubUpgrade(ctx.from!.id);
    await edit(ctx, 'cancelled', {});
  });
}
