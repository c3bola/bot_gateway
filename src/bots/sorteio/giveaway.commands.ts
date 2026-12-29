import { Context, Telegraf } from 'telegraf';
import { BotRuntime } from '../../core/api/runtime';
import { Giveaway, TelegramUser } from '../../core/api/types';
import { CommandHandler, registerAction } from '../../core/telegram/commands';
import { esc, mention, mentionPerson } from '../../core/telegram/html';
import { sendLog } from '../../core/telegram/logs';
import { IncomingMessage, isPrivateChat, replyHtml, toUser } from '../../core/telegram/message';
import { announceResult, refreshSoon, winnersOf } from './giveaway.messages';
import { parseCaption, parseDateTime } from './parse';

const MILESTONE = 10;
const RULES = { channel: '@CentralFortnite', messageId: 49, link: 'https://t.me/CentralFortnite/49' };

const JOIN_ANSWERS = {
  joined: (name: string) => `${name} está participando da ação promocional!`,
  already_joined: () => 'Você já está participando da ação promocional.',
  closed: () => '❌ Esta ação promocional já foi encerrada.',
  subscription_required: () => '⭐ Esta ação promocional é exclusiva para assinantes do Clubinho. Use /assinatura no meu privado para ver a sua situação.',
};

export function giveawayCommands(_runtime: BotRuntime): Record<string, CommandHandler> {
  return {
    regulamento: async (ctx, { access }) => {
      const link = () => replyHtml(ctx, `📋 <b>Regulamento</b>\n\nLeia o regulamento completo: ${RULES.link}`);
      // Uma cópia não tem versão efêmera: no grupo ela apareceria para todos.
      if (!isPrivateChat(ctx) && access.isEphemeral) return link();
      await ctx.telegram.copyMessage(ctx.chat!.id, RULES.channel, RULES.messageId)
        .catch(link);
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
