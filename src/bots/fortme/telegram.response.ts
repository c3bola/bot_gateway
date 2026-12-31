import { Context, Telegram, TelegramError } from 'telegraf';
import { esc } from '../../core/telegram/html';
import { IncomingMessage, isNotModified, isPermanent, messageOf, repliedMessage, sleep, threadOf } from '../../core/telegram/message';
import { DirectMessage, FortmeResponse } from './api.types';
import { withoutInline } from './games';
import { edit, MessageRef, Outgoing, remove, resolveFile, send, SentMessage, Target } from './telegram.sender';

async function toOutgoing(response: FortmeResponse | DirectMessage): Promise<Outgoing> {
  const type = !response.type || response.type === 'temporary_message' || response.type === 'none' ? 'text' : response.type;
  const caption = 'caption' in response ? response.caption : undefined;
  if (type === 'game') return { type, game: 'gameShortName' in response ? response.gameShortName : undefined, markup: response.replyMarkup };
  if (type === 'widget') return { type, html: response.text, height: 'height' in response ? response.height : undefined, text: caption, parseMode: response.parseMode, markup: response.replyMarkup };
  return {
    type, text: type === 'text' ? response.text : caption ?? response.text, file: type === 'text' ? undefined : await resolveFile(response),
    parseMode: response.parseMode, markup: response.replyMarkup,
  };
}

/** Mensagem do comando: a própria, ou a que o menu do botão respondeu. */
export function commandMessageId(ctx: Context): number | undefined {
  const menu = ctx.callbackQuery?.message as IncomingMessage | undefined;
  return messageOf(ctx)?.message_id ?? (menu && repliedMessage(menu)?.message_id);
}

function targetOf(ctx: Context, response: FortmeResponse): Target {
  const message = messageOf(ctx) ?? (ctx.callbackQuery?.message as IncomingMessage | undefined);
  return {
    chatId: ctx.chat!.id, threadId: threadOf(message), replyTo: response.replyToMessageId ?? commandMessageId(ctx),
    receiverUserId: response.ephemeral && response.type !== 'game' && ctx.chat!.type !== 'private' ? ctx.from!.id : undefined, callbackQueryId: ctx.callbackQuery?.id,
  };
}

/** Envia a resposta de um comando. `none` significa que o bot não deve dizer nada. */
export async function sendResponse(ctx: Context, response: FortmeResponse): Promise<SentMessage | null> {
  sendDirectMessages(ctx.telegram, response.directMessages);
  if (response.type === 'none') return null;
  const content = await toOutgoing(response);
  if (content.type === 'game') return sendGame(ctx, targetOf(ctx, response), content);
  return send(ctx.telegram, targetOf(ctx, response), content);
}

/** Sem o jogo criado no BotFather com este nome, o Telegram recusa: a pessoa recebe uma explicação, e o motivo fica no console. */
async function sendGame(ctx: Context, target: Target, content: Outgoing): Promise<SentMessage> {
  return send(ctx.telegram, target, { ...content, markup: withoutInline(ctx, content.markup) }).catch((error) => {
    if (!(error instanceof TelegramError) || error.code !== 400) throw error;
    console.warn(`[Jogos] O Telegram recusou o jogo "${content.game}": ${error.description}. Confira o nome curto em Comunidade > Jogos > Telegram.`);
    return send(ctx.telegram, target, { type: 'text', text: '⚠️ O jogo não abriu aqui. A equipe precisa conferir o cadastro dele no Telegram.' });
  });
}

/** Aplica a resposta de um botão sobre a mensagem em que ele está. */
export async function applyToMessage(ctx: Context, response: FortmeResponse): Promise<void> {
  const answer = response.callbackAnswer;
  await ctx.answerCbQuery(answer?.text?.slice(0, 200), { show_alert: answer?.showAlert }).catch(() => undefined);
  sendDirectMessages(ctx.telegram, response.directMessages);

  const message = ctx.callbackQuery?.message as (IncomingMessage & { ephemeral_message_id?: number }) | undefined;
  if (!message) return;
  const ref: MessageRef = { chatId: message.chat.id, messageId: message.message_id, ephemeralId: message.ephemeral_message_id, userId: ctx.from!.id };

  if (response.action === 'delete') return remove(ctx.telegram, ref);
  if (response.type === 'none') {
    if (response.replyMarkup) await ignoreUnchanged(edit(ctx.telegram, ref, 'MessageReplyMarkup', { reply_markup: response.replyMarkup }));
    return;
  }

  const content = await toOutgoing(response);
  const target = targetOf(ctx, response);
  if (content.type === 'game') {
    await sendGame(ctx, target, content);
    await remove(ctx.telegram, ref);
    return;
  }
  if (content.type === 'widget') {
    // O menu continua aberto. O botão já foi respondido, então a recusa do Telegram precisa virar mensagem.
    await send(ctx.telegram, target, content).catch(async (error) => {
      if (!(error instanceof TelegramError)) throw error;
      await send(ctx.telegram, target, { type: 'text', text: `⚠️ O Telegram recusou a animação: <code>${esc(error.description)}</code>` });
    });
    return;
  }
  if (response.action !== 'replace') {
    // Um menu visível só para a pessoa continua assim quando precisa ser reenviado.
    if (ref.ephemeralId) target.receiverUserId = ref.userId;
    const isMedia = Boolean(message.photo ?? message.video ?? message.animation ?? message.document);
    try {
      if (content.type === 'text' && !isMedia) {
        return await ignoreUnchanged(edit(ctx.telegram, ref, 'MessageText', {
          text: content.text || ' ', parse_mode: content.parseMode ?? 'HTML', link_preview_options: { is_disabled: true }, reply_markup: content.markup }));
      }
      if (content.type !== 'text' && isMedia && !ref.ephemeralId) {
        return await ignoreUnchanged(edit(ctx.telegram, ref, 'MessageMedia', {
          media: { type: content.type, media: content.file, caption: content.text, parse_mode: content.parseMode ?? 'HTML' }, reply_markup: content.markup }));
      }
    } catch (error) {
      // Mensagem antiga demais ou já apagada: segue com uma nova.
      if (!isPermanent(error)) throw error;
    }
  }
  // Envia antes de apagar, para uma falha não deixar a pessoa sem o menu.
  await send(ctx.telegram, target, content);
  await remove(ctx.telegram, ref);
}

const ignoreUnchanged = async (operation: Promise<unknown>): Promise<void> => {
  await operation.catch((error) => {
    if (!isNotModified(error)) throw error;
  });
};

/** Avisos para outras pessoas saem em segundo plano; quem bloqueou o bot é ignorado. */
export function sendDirectMessages(telegram: Telegram, messages: DirectMessage[] = []): void {
  void (async () => {
    for (const message of messages) {
      await toOutgoing(message).then((content) => send(telegram, { chatId: message.chatId, threadId: message.threadId }, content)).catch(() => undefined);
      await sleep(120);
    }
  })();
}
