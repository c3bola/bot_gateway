import { Telegram } from 'telegraf';
import type { InlineKeyboardMarkup, Message } from 'telegraf/types';
import { BotRuntime } from '../../core/api/runtime';
import { Giveaway } from '../../core/api/types';
import { loadImage } from '../../core/telegram/customCommands';
import { esc, formatDateTime, mentionPerson, messageLink } from '../../core/telegram/html';
import { isNotModified, keyboard, button, sendExtra, sendPrivate, sleep, withRetry } from '../../core/telegram/message';

/** Limite do Telegram para legendas de foto. */
const CAPTION_LIMIT = 1024;
const WINNERS_IN_CAPTION = 15;
/** Uma edição a cada 3 segundos por sorteio: muitos cliques seguidos passariam do limite do Telegram. */
const REFRESH_DELAY_MS = 3000;
/** O Telegram aceita cerca de 30 mensagens por segundo. */
const MESSAGE_INTERVAL_MS = 40;

export const winnersOf = (giveaway: Giveaway) =>
  giveaway.participants.filter((person) => person.isWinner).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

function markupFor({ id, status }: Giveaway): InlineKeyboardMarkup {
  return keyboard(status === 'Ativo' ? [
    [button('Participar da ação', `participar_${id}`)],
    [button('Apurar (apenas adm)', `sortear_${id}`)],
    [button('❌ Cancelar ação', `cancelar_${id}`)],
  ] : []);
}

/** Sorteios criados no Telegram guardam a legenda original inteira na descrição; os do painel têm o texto montado aqui. */
function bodyOf({ title, date, type, value, description }: Giveaway): string {
  if (description?.includes(title)) return description;
  return [
    `🎉 ${title}`, '', date && `📅 Data da Ação Promocional: ${formatDateTime(date)}`, `🏷️ Tipo de Ação: ${type}`, value && `💰 Valor: ${value}`,
    description && `\n${description}`,
  ].filter((line) => typeof line === 'string').join('\n').trim();
}

function footerOf(giveaway: Giveaway): string {
  const { participants, status, drawnAt } = giveaway;
  // Quem participa sabe de antemão como a chance é calculada.
  const rule = status === 'Ativo' && giveaway.chanceText ? [esc(giveaway.chanceText)] : [];
  const lines = participants.length ? [`Participantes: ${participants.length}`] : [];
  if (status === 'Cancelado') lines.push('❌ <b>AÇÃO PROMOCIONAL CANCELADA</b>');
  if (status === 'Finalizado') {
    const winners = winnersOf(giveaway);
    const names = winners.slice(0, WINNERS_IN_CAPTION).map((person) => mentionPerson({ ...person, name: person.name.slice(0, 40) }));
    if (winners.length > names.length) names.push(`e mais ${winners.length - names.length}`);
    lines.push(`${winners.length === 1 ? 'O vencedor é' : 'Os vencedores são'}:\n${names.join('\n')}`);
    if (drawnAt) lines.push(`Ação realizada em: ${formatDateTime(drawnAt)}`);
  }
  return [...rule, ...lines].join('\n\n');
}

/** O resultado sempre cabe na legenda: quem é cortado, se preciso, é o texto do sorteio. */
export function giveawayText(giveaway: Giveaway): string {
  const footer = footerOf(giveaway);
  const room = CAPTION_LIMIT - footer.replace(/<[^>]+>/g, '').length - 3;
  const body = bodyOf(giveaway);
  return `${esc(body.length > room ? `${body.slice(0, room - 1)}…` : body)}${footer ? `\n\n${footer}` : ''}`;
}

/** Publica e fixa o sorteio no grupo. */
export async function publishGiveaway(telegram: Telegram, giveaway: Giveaway): Promise<{ messageId: number; fileId?: string }> {
  const chatId = giveaway.groupTelegramId;
  const { link_preview_options, ...extra } = sendExtra({ markup: markupFor(giveaway) });
  const text = giveawayText(giveaway);
  const photo = giveaway.telegramFileId ?? (giveaway.imageUrl ? await loadImage(giveaway.imageUrl) : null);
  const sent = await withRetry<Message.PhotoMessage | Message.TextMessage>(() => photo
    ? telegram.sendPhoto(chatId, photo, { ...extra, caption: text })
    : telegram.sendMessage(chatId, text, { ...extra, link_preview_options }));
  await telegram.pinChatMessage(chatId, sent.message_id).catch(() => undefined);
  return { messageId: sent.message_id, fileId: 'photo' in sent ? sent.photo.at(-1)?.file_id : undefined };
}

/** Deixa a mensagem do grupo igual ao estado do sorteio: participantes, resultado e botões. */
export async function updateGiveawayMessage(telegram: Telegram, giveaway: Giveaway): Promise<void> {
  const { groupTelegramId: chatId, telegramMessageId: messageId } = giveaway;
  if (!messageId) return;
  const text = giveawayText(giveaway);
  const extra = { parse_mode: 'HTML' as const, reply_markup: markupFor(giveaway) };
  await withRetry(async () => giveaway.telegramFileId || giveaway.imageUrl
    ? telegram.editMessageCaption(chatId, messageId, undefined, text, extra)
    : telegram.editMessageText(chatId, messageId, undefined, text, extra)).catch((error) => {
    if (!isNotModified(error)) throw error;
  });
}

const refreshing = new Set<string>();

/** Atualiza o contador de participantes em instantes, juntando os cliques desse intervalo em uma única edição. */
export function refreshSoon(telegram: Telegram, runtime: BotRuntime, giveawayId: string): void {
  if (refreshing.has(giveawayId)) return;
  refreshing.add(giveawayId);
  setTimeout(async () => {
    refreshing.delete(giveawayId);
    try {
      await updateGiveawayMessage(telegram, await runtime.giveaway(giveawayId));
    } catch (error) {
      console.warn(`[Sorteio] Contador de ${giveawayId} não atualizado:`, error instanceof Error ? error.message : error);
    }
  }, REFRESH_DELAY_MS);
}

/** Publica o desfecho. Num sorteio apurado, também parabeniza no grupo e avisa cada ganhador no privado. */
export async function announceResult(telegram: Telegram, giveaway: Giveaway): Promise<void> {
  // A mensagem original pode ter sido apagada; o resultado precisa sair mesmo assim.
  await updateGiveawayMessage(telegram, giveaway).catch((error) => console.warn('[Sorteio] Mensagem não atualizada:', error instanceof Error ? error.message : error));
  if (giveaway.status !== 'Finalizado') return;
  const winners = winnersOf(giveaway);
  await withRetry(() => telegram.sendMessage(giveaway.groupTelegramId, `🎉 Parabéns ${winners.length === 1 ? 'ao vencedor' : 'aos vencedores'}:\n${winners.map(mentionPerson).join('\n')}`,
    sendExtra({ replyTo: giveaway.telegramMessageId ?? undefined })));
  for (const [index, winner] of winners.entries()) {
    if (!winner.telegramId) continue;
    await sendPrivate(telegram, winner.telegramId, `🎉 <b>Parabéns! Você ganhou uma ação promocional!</b>\n\n🏆 <b>Posição:</b> ${index + 1}º lugar\n📝 <b>Ação promocional:</b> ${esc(giveaway.title)}\n💬 <b>Grupo:</b> ${esc(giveaway.groupName)}\n📅 <b>Data:</b> ${formatDateTime(giveaway.drawnAt ?? new Date())}\n\n✨ Entre em contato com os administradores para resgatar seu prêmio!`);
    await sleep(MESSAGE_INTERVAL_MS);
  }
}

/** Sorteios do Clubinho são avisados no privado de cada assinante. */
export async function notifySubscribers(telegram: Telegram, runtime: BotRuntime, giveaway: Giveaway, messageId: number): Promise<void> {
  if (!giveaway.requiresSubscription) return;
  const text = `🎉 <b>Nova Ação Promocional Disponível!</b>\n\n🎯 <b>${esc(giveaway.title)}</b>\n📅 <b>Data:</b> ${giveaway.date ? formatDateTime(giveaway.date) : 'A definir'}\n🏷️ <b>Tipo:</b> ${esc(giveaway.type)}\n💬 <b>Grupo:</b> ${esc(giveaway.groupName)}\n\n✨ Participe agora para concorrer!`;
  const link = keyboard([[{ text: '🎟️ Abrir ação promocional', url: messageLink(giveaway.groupTelegramId, messageId) }]]);
  for (const { telegramId, status } of await runtime.subscribers()) {
    if (!telegramId || status === 'Inativo') continue;
    await sendPrivate(telegram, telegramId, text, link);
    await sleep(MESSAGE_INTERVAL_MS);
  }
}
