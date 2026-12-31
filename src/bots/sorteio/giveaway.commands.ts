import { Context, Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Giveaway, OpenGiveaway, TelegramUser } from '../../core/api/types';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { respond } from '../../core/telegram/customCommands';
import { esc, formatDate, formatDateTime, mention, mentionPerson, messageLink } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { IncomingMessage, isPrivateChat, keyboard, replyHtml, toUser } from '../../core/telegram/message';
import { announceResult, refreshSoon, winnersOf } from './giveaway.messages';
import { parseCaption, parseDateTime } from './parse';

const MILESTONE = 10;
const RULES = { channel: '@CentralFortnite', messageId: 49, link: 'https://t.me/CentralFortnite/49' };

const JOIN_ANSWERS = {
  joined: (name: string) => `${name} está participando da ação promocional!`,
  already_joined: () => 'Você já está participando da ação promocional.',
  closed: () => '❌ Esta ação promocional já foi encerrada.',
  subscription_required: () => '⭐ Esta ação promocional é exclusiva para assinantes do Clubinho. Use /plano no meu privado para ver a sua situação.',
};

const MAX_LISTED = 10;
const cut = (text: string, size: number): string => text.length > size ? `${text.slice(0, size - 1)}…` : text;

function openText({ title, value, date, groupName, participants, hasJoined, canJoin, luck }: OpenGiveaway): string {
  const situation = hasJoined ? '✅ Você está participando' : canJoin ? '👉 Você ainda não participa' : '⭐ Só para assinantes do Clubinho: veja em /plano';
  return [`<b>${esc(cut(title, 100))}</b>${value ? ` · ${esc(cut(value, 40))}` : ''}`, `${date ? `📅 ${formatDateTime(date)} · ` : ''}👥 ${participants} ${participants === 1 ? 'participante' : 'participantes'} · 💬 ${esc(cut(groupName, 40))}`,
    situation, ...(luck && canJoin ? [esc(luck)] : [])].join('\n');
}

export function giveawayCommands(runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    acoes: async (ctx) => {
      const { open, wins } = await runtime.personGiveaways(ctx.from!.id);
      const won = wins.length ? `🏆 <b>Você já ganhou:</b> ${wins.slice(0, 5).map((item) => `${esc(cut(item.title, 60))} (${formatDate(item.drawnAt)})`).join(', ')}${wins.length > 5 ? ` e mais ${wins.length - 5}` : ''}` : '';
      if (!open.length) return respond(ctx, runtime, 'acoes/none', { wins: won });
      const shown = open.slice(0, MAX_LISTED);
      await respond(ctx, runtime, 'acoes', { list: shown.map(openText).join('\n\n'), wins: won }, keyboard(shown
        .map(({ title, hasJoined, groupTelegramId, telegramMessageId }) => [{ text: `${hasJoined ? '🔎 Ver' : '🎟️ Participar'}: ${cut(title, 40)}`, url: messageLink(groupTelegramId, telegramMessageId) }])));
    },

    regulamento: async (ctx, { access }) => {
      const link = () => replyHtml(ctx, `📋 <b>Regulamento</b>\n\nLeia o regulamento completo: ${RULES.link}`);
      // Uma cópia não tem versão efêmera: no grupo ela apareceria para todos.
      if (!isPrivateChat(ctx) && access.isEphemeral) return link();
      await ctx.telegram.copyMessage(ctx.chat!.id, RULES.channel, RULES.messageId)
        .catch(link);
    },
  };
}

/** O Telegram mostra até 200 caracteres: se a chance não couber, ela sai inteira, e nunca pela metade. */
function joinAnswer(result: keyof typeof JOIN_ANSWERS, name: string, luck: string | null | undefined): string {
  const text = JOIN_ANSWERS[result](cut(name, 60));
  const full = luck && (result === 'joined' || result === 'already_joined') ? `${text}\n\n${luck}` : text;
  return (full.length <= 200 ? full : text).slice(0, 200);
}

export function registerGiveawayButtons(bot: Telegraf, runtime: BotRuntime): void {
  registerAction(bot, runtime, /^participar_(.+)$/, 'community', async (ctx, [, id]) => {
    const { result, total, luck } = await runtime.joinGiveaway(id, toUser(ctx.from!));
    await ctx.answerCbQuery(joinAnswer(result, ctx.from!.first_name, luck), { show_alert: true });
    if (result === 'joined' || result === 'closed') refreshSoon(ctx.telegram, runtime, id);
    if (result === 'joined' && total % MILESTONE === 0) {
      await sendLog(ctx.telegram, runtime, 'raffle', `📊 <b>Sorteio com ${total} participantes</b>\n\n🎯 <b>ID:</b> <code>${esc(id)}</code>\n💬 <b>Grupo:</b> ${esc(ctx.chat && 'title' in ctx.chat ? ctx.chat.title : '-')}`);
    }
  });

  registerAction(bot, runtime, /^sortear_([^_]+)$/, 'admin', async (ctx, [, id]) => {
    const giveaway = await runtime.drawGiveaway(id);
    await ctx.answerCbQuery('Ação promocional finalizada!', { show_alert: true }).catch(() => undefined);
    await announceResult(ctx.telegram, giveaway);
    await logRaffle(ctx, runtime, '🎊 <b>Sorteio finalizado</b>', giveaway, [
      `👥 <b>Participantes:</b> ${giveaway.participants.length}`, `🏆 <b>Vencedores:</b>\n${winnersOf(giveaway).map((winner, index) => `${index + 1}º - ${mentionPerson(winner)}`).join('\n')}`]);
  });

  registerAction(bot, runtime, /^cancelar_([^_]+)$/, 'admin', async (ctx, [, id]) => {
    const giveaway = await runtime.cancelGiveaway(id);
    await ctx.answerCbQuery('✅ Ação promocional cancelada com sucesso!', { show_alert: true }).catch(() => undefined);
    await announceResult(ctx.telegram, giveaway);
    await logRaffle(ctx, runtime, '❌ <b>Sorteio cancelado</b>', giveaway);
  });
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
  const date = /(?:Sorteio realizado|Ação realizada) em:\s*(.+?)$/im.exec(text)?.[1];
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
