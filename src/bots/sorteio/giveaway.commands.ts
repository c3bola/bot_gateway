import { Context, Telegraf } from 'telegraf';
import { ApiError } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { Giveaway, TelegramUser } from '../../core/api/types';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { esc, formatDateTime, formatMoney, mention, mentionPerson, mentionUser, saoPauloNow, splitText } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { button, deleteQuietly, editHtml, IncomingMessage, keyboard, replyHtml, requirePrivate, sendExtra, toUser } from '../../core/telegram/message';
import { runInBackground } from './background';
import { announceResult, notifySubscribers, publishGiveaway, refreshSoon, winnersOf } from './giveaway.messages';
import { parseCaption, parseDateTime, parseMoney } from './parse';

const MAX_WINNERS = 50;
const MILESTONE = 10;
const RULES = { channel: '@CentralFortnite', messageId: 49, link: 'https://t.me/CentralFortnite/49' };

const STATUS: Record<string, { value: Giveaway['status']; label: string; icon: string }> = {
  open: { value: 'Ativo', label: 'Abertos', icon: '🟢' },
  drawn: { value: 'Finalizado', label: 'Sorteados', icon: '🏆' },
  cancelled: { value: 'Cancelado', label: 'Cancelados', icon: '❌' },
};
const iconOf = (status: Giveaway['status']) => Object.values(STATUS).find((item) => item.value === status)!.icon;

const JOIN_ANSWERS = {
  joined: (name: string) => `${name} está participando do sorteio!`,
  already_joined: () => 'Você já está participando do sorteio.',
  closed: () => '❌ Este sorteio já foi encerrado.',
  subscription_required: () => '⭐ Este sorteio é exclusivo para assinantes do Clubinho. Use /assinatura no meu privado para ver a sua situação.',
};

export function giveawayCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    novosorteio: async (ctx, { args, message }) => {
      const photo = message.reply_to_message?.photo?.at(-1);
      if (ctx.chat!.type === 'private') return replyHtml(ctx, '❌ Use este comando no grupo do sorteio.');
      if (!photo) return replyHtml(ctx, '❌ Responda a uma mensagem com a imagem do sorteio.\n\n<code>/novosorteio 3</code> cria um sorteio com 3 vencedores.');
      const winnersCount = args ? Number(args.split(/\s+/)[0]) : 1;
      if (!Number.isInteger(winnersCount) || winnersCount < 1 || winnersCount > MAX_WINNERS) return replyHtml(ctx, `❌ Informe um número de vencedores entre 1 e ${MAX_WINNERS}.`);

      const caption = message.reply_to_message!.caption ?? '';
      const info = parseCaption(caption);
      const giveaway = await runtime.createGiveaway({
        chatId: ctx.chat!.id, requestedBy: ctx.from!.id, winnersCount, telegramFileId: photo.file_id, date: info.date, type: info.type,
        title: (info.title ?? caption.split('\n').find((line) => line.trim())?.trim() ?? 'Sorteio').slice(0, 255),
        value: info.cost ? formatMoney(info.cost) : undefined, description: caption || undefined,
      });
      const sent = await publishGiveaway(ctx.telegram, giveaway).catch(async (error) => {
        await runtime.cancelGiveaway(giveaway.id).catch(() => undefined);
        throw error;
      });
      await runtime.updateGiveaway(giveaway.id, { telegramMessageId: sent.messageId, telegramFileId: sent.fileId, cost: info.cost });
      await deleteQuietly(ctx.telegram, ctx.chat!.id, message.message_id);
      runInBackground(`avisar assinantes do sorteio ${giveaway.number}`, () => notifySubscribers(ctx.telegram, runtime, giveaway, sent.messageId));
      await logRaffle(ctx, runtime, '🎲 <b>Novo sorteio criado</b>', giveaway, [`🏆 <b>Vencedores:</b> ${winnersCount}`, info.cost ? `💰 <b>Valor:</b> ${formatMoney(info.cost)}` : '']);
    },

    sorteios: async (ctx) => {
      if (!await requirePrivate(ctx)) return;
      await replyHtml(ctx, '🎲 <b>Sorteios</b>\n\nEscolha a situação:', keyboard([Object.entries(STATUS).map(([key, { label, icon }]) => button(`${icon} ${label}`, `sorteios_status_${key}`))]));
    },

    participantes: async (ctx, { args }) => {
      if (!await requirePrivate(ctx)) return;
      if (args) return sendParticipants(ctx, await runtime.giveaway(args.split(/\s+/)[0].replace(/^#/, '')));
      const open = (await runtime.giveaways('Ativo')).slice(0, 20);
      await replyHtml(ctx, open.length ? '👥 <b>Participantes</b>\n\nEscolha um sorteio aberto ou use <code>/participantes número</code>.' : '📭 Nenhum sorteio aberto.\n\n💡 Para ver um sorteio encerrado: <code>/participantes número</code>',
        keyboard(open.map((giveaway) => [button(`#${giveaway.number} ${giveaway.title}`.slice(0, 60), `ver_participantes_${giveaway.id}`)])));
    },

    register: async (ctx, { message }) => {
      const replied = message.reply_to_message;
      if (ctx.chat!.type === 'private' || !replied) return replyHtml(ctx, '❌ Responda, no grupo, à mensagem de um sorteio já finalizado.\n\nEla precisa ter os vencedores marcados, no formato:\n<i>O vencedor é:\n[nome do vencedor]\nSorteio realizado em: 12/09/2025, 00:34:30</i>');
      const result = parseResult(replied);
      if (!result) return replyHtml(ctx, '❌ Esta mensagem não parece ser um sorteio finalizado.\n\nEla precisa ter "O vencedor é:" ou "Os vencedores são:".');
      if (!result.winners.length) return replyHtml(ctx, '❌ Não consegui identificar os vencedores: o nome deles precisa estar marcado com o perfil na mensagem.');
      const existing = await runtime.giveaway(`m${replied.message_id}`).catch((error) => {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      });
      if (existing?.groupTelegramId === ctx.chat!.id) return replyHtml(ctx, `⚠️ Este sorteio já está registrado com o número <b>#${existing.number}</b>.`);
      const giveaway = await runtime.importGiveaway({
        chatId: ctx.chat!.id, requestedBy: ctx.from!.id, title: result.title, drawnAt: result.drawnAt, participants: result.winners, winnerIds: result.winners.map((winner) => winner.id),
      });
      await runtime.updateGiveaway(giveaway.id, { telegramMessageId: replied.message_id });
      await logRaffle(ctx, runtime, '🎉 <b>Sorteio antigo registrado</b>', giveaway, [`🏆 <b>Vencedores:</b>\n${result.winners.map(mentionUser).join('\n')}`]);
      await replyHtml(ctx, `✅ <b>Sorteio registrado!</b>\n\n🎯 <b>Número:</b> #${giveaway.number}\n🎁 <b>Prêmio:</b> ${esc(giveaway.title)}\n🏆 <b>Vencedores:</b>\n${result.winners.map(mentionUser).join('\n')}`);
    },

    setcusto: async (ctx, { args, context }) => {
      if (!await requirePrivate(ctx)) return;
      if (context.role === 'moderator') return replyHtml(ctx, '❌ Moderadores não podem alterar custos.');
      const [reference, value, extra] = args.split(/\s+/);
      const cost = value ? parseMoney(value) : null;
      if (!args) {
        const month = saoPauloNow().date.slice(0, 7);
        const giveaways = (await runtime.giveaways()).filter((giveaway) => saoPauloNow(new Date(giveaway.drawnAt ?? giveaway.createdAt)).date.startsWith(month));
        const lines = giveaways.map((giveaway) => `${iconOf(giveaway.status)} <b>#${giveaway.number}</b> ${esc(giveaway.title)}\n   💰 ${formatMoney(giveaway.cost)} · 📅 ${formatDateTime(giveaway.createdAt)}`);
        return sendParts(ctx, ['📋 <b>Sorteios do mês</b>', '', ...(lines.length ? lines : ['<i>Nenhum sorteio neste mês.</i>']), '', '💡 Para definir o custo: <code>/setcusto número valor</code>']);
      }
      if (!/^#?\d+$/.test(reference) || cost === null || extra) return replyHtml(ctx, '❌ <b>Uso incorreto!</b>\n\n📝 <code>/setcusto número valor</code>\n\n<b>Exemplo:</b> <code>/setcusto 12 38,50</code>');
      const before = await runtime.giveaway(reference.replace('#', ''));
      const giveaway = await runtime.updateGiveaway(before.id, { cost });
      await logRaffle(ctx, runtime, '💰 <b>Custo do sorteio atualizado</b>', giveaway, [`📊 <b>Antes:</b> ${formatMoney(before.cost)}`, `📈 <b>Agora:</b> ${formatMoney(cost)}`]);
      await replyHtml(ctx, `✅ <b>Custo atualizado!</b>\n\n🎲 <b>#${giveaway.number}</b> ${esc(giveaway.title)}\n📊 <b>Antes:</b> ${formatMoney(before.cost)}\n📈 <b>Agora:</b> ${formatMoney(cost)}`);
    },

    regulamento: async (ctx) => {
      if (!await requirePrivate(ctx)) return;
      await ctx.telegram.copyMessage(ctx.chat!.id, RULES.channel, RULES.messageId)
        .catch(() => replyHtml(ctx, `📋 <b>Regulamento</b>\n\nLeia o regulamento completo: ${RULES.link}`));
    },
  };
}

export function registerGiveawayButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^participar_(.+)$/, 'community', async (ctx, [, id]) => {
    const { result, total } = await runtime.joinGiveaway(id, toUser(ctx.from!));
    await ctx.answerCbQuery(JOIN_ANSWERS[result](ctx.from!.first_name).slice(0, 200), { show_alert: true });
    if (result === 'joined' || result === 'closed') refreshSoon(ctx.telegram, runtime, id);
    if (result === 'joined' && total % MILESTONE === 0) {
      await sendLog(ctx.telegram, runtime, 'raffle', `📊 <b>Sorteio com ${total} participantes</b>\n\n🎯 <b>ID:</b> <code>${esc(id)}</code>\n💬 <b>Grupo:</b> ${esc(ctx.chat && 'title' in ctx.chat ? ctx.chat.title : '-')}`);
    }
  });

  registerAction(bot, runtime, /^sortear_([^_]+)$/, 'admin', async (ctx, [, id]) => {
    const giveaway = await runtime.drawGiveaway(id);
    await ctx.answerCbQuery('Sorteio finalizado!', { show_alert: true }).catch(() => undefined);
    await announceResult(ctx.telegram, giveaway);
    await logRaffle(ctx, runtime, '🎊 <b>Sorteio finalizado</b>', giveaway, [
      `👥 <b>Participantes:</b> ${giveaway.participants.length}`, `🏆 <b>Vencedores:</b>\n${winnersOf(giveaway).map((winner, index) => `${index + 1}º - ${mentionPerson(winner)}`).join('\n')}`]);
  });

  registerAction(bot, runtime, /^cancelar_([^_]+)$/, 'admin', async (ctx, [, id]) => {
    const giveaway = await runtime.cancelGiveaway(id);
    await ctx.answerCbQuery('✅ Sorteio cancelado com sucesso!', { show_alert: true }).catch(() => undefined);
    await announceResult(ctx.telegram, giveaway);
    await logRaffle(ctx, runtime, '❌ <b>Sorteio cancelado</b>', giveaway);
  });

  registerAction(bot, runtime, /^sorteios_status_(open|drawn|cancelled)$/, 'admin', async (ctx, [, key]) => {
    const { value, label, icon } = STATUS[key];
    const giveaways = await runtime.giveaways(value);
    const lines = giveaways.map((giveaway) => [
      `<b>#${giveaway.number}</b> ${esc(giveaway.title)}`, `   💬 ${esc(giveaway.groupName)} · 👥 ${giveaway.participants.length} · 📅 ${formatDateTime(giveaway.drawnAt ?? giveaway.createdAt)}`,
      ...(value === 'Finalizado' ? [`   🏆 ${winnersOf(giveaway).map(mentionPerson).join(', ')}`, `   💰 ${formatMoney(giveaway.cost)}`] : []),
    ].join('\n'));
    const [first, ...rest] = splitText([`${icon} <b>Sorteios ${label.toLowerCase()}</b> (${giveaways.length})`, '', ...(lines.length ? lines : ['<i>Nenhum sorteio nesta situação.</i>'])]);
    await editHtml(ctx, first, keyboard([Object.entries(STATUS).map(([status, item]) => button(`${item.icon} ${item.label}`, `sorteios_status_${status}`))]));
    for (const part of rest) await ctx.telegram.sendMessage(ctx.chat!.id, part, sendExtra({}));
  });

  registerAction(bot, runtime, /^ver_participantes_(.+)$/, 'admin', async (ctx, [, id]) => sendParticipants(ctx, await runtime.giveaway(id)));
}

async function sendParticipants(ctx: Context, giveaway: Giveaway): Promise<void> {
  const people = giveaway.participants.map((person, index) => `${index + 1}. ${person.isWinner ? '🏆 ' : ''}${mentionPerson(person)}${person.username ? ` (@${esc(person.username)})` : ''} · <code>${person.telegramId ?? '-'}</code>`);
  await sendParts(ctx, [`👥 <b>Participantes do sorteio #${giveaway.number}</b>`, `🎯 ${esc(giveaway.title)}`, `${iconOf(giveaway.status)} ${giveaway.status} · ${people.length} participante(s)`, '', ...(people.length ? people : ['<i>Ninguém está participando.</i>'])]);
}

async function sendParts(ctx: Context, lines: string[]): Promise<void> {
  for (const part of splitText(lines)) await ctx.telegram.sendMessage(ctx.chat!.id, part, sendExtra({}));
}

/** Lê uma mensagem de resultado publicada pelo bot antigo. Os vencedores vêm das menções, que trazem o ID de cada um. */
export function parseResult(message: Pick<IncomingMessage, 'text' | 'caption' | 'entities' | 'caption_entities'>): { title: string; winners: TelegramUser[]; drawnAt?: string } | null {
  const text = message.text ?? message.caption ?? '';
  const heading = /Os?\s+vencedor(?:es)?\s+(?:é|são):/i.exec(text);
  if (!heading) return null;
  const winners = new Map<number, TelegramUser>();
  for (const entity of message.entities ?? message.caption_entities ?? []) {
    if (entity.type === 'text_mention' && entity.offset > heading.index) winners.set(entity.user.id, toUser(entity.user));
  }
  const date = /Sorteio realizado em:\s*(.+?)$/im.exec(text)?.[1];
  return {
    title: (parseCaption(text).title ?? text.split('\n').find((line) => line.trim())!.trim()).slice(0, 255),
    winners: [...winners.values()], drawnAt: date && parseDateTime(date),
  };
}

function logRaffle(ctx: Context, runtime: BotRuntime, title: string, giveaway: Giveaway, details: string[] = []): Promise<unknown> {
  const { id, first_name: name } = ctx.from!;
  return sendLog(ctx.telegram, runtime, 'raffle', [
    title, '', `🎯 <b>Sorteio:</b> #${giveaway.number} ${esc(giveaway.title)}`, `💬 <b>Grupo:</b> ${esc(giveaway.groupName)}`, ...details.filter(Boolean),
    `👮 <b>Por:</b> ${mention(id, name)} (<code>${id}</code>)`].join('\n'));
}
