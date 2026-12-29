import { Context, TelegramError } from 'telegraf';
import { callTelegram, isPermanent, privateLink } from './message';
import { isUpload } from './replies';

/** Envios que aceitam `ephemeral_message_parameters`: a mensagem aparece só para uma pessoa no grupo. */
const SENDS = new Set(['sendMessage', 'sendPhoto', 'sendVideo', 'sendAnimation', 'sendDocument', 'sendAudio', 'sendVoice', 'sendSticker']);

/** `callbackQueryId`: o toque que gerou a resposta. Com ele, o bot não precisa ser administrador do grupo, por 15 segundos. */
export interface Receiver { userId: number; callbackQueryId?: string }

const refusedIn = new Set<number>();

/**
 * Envia só para uma pessoa. Fora de um botão, o Telegram exige que o bot seja administrador do grupo.
 * Se ele recusar, a mensagem sai normal: melhor todos verem do que ninguém. `onRefusal` troca isso no que tem dados da pessoa.
 */
export async function sendEphemeral<T>(payload: Record<string, unknown>, receiver: Receiver, post: (payload: Record<string, unknown>) => Promise<T>, onRefusal = () => post(payload)): Promise<T> {
  const parameters = { receiver_user_id: receiver.userId, callback_query_id: receiver.callbackQueryId };
  // Num envio com arquivo o Telegraf descarta objetos: vai como texto, igual ao `reply_parameters`.
  const personal = { ...payload, ephemeral_message_parameters: Object.values(payload).some(isUpload) ? JSON.stringify(parameters) : parameters };
  let refusal: unknown;
  try {
    return await post(personal);
  } catch (error) {
    if (!isPermanent(error)) throw error;
    refusal = error;
  }
  // Uma mensagem efêmera não sai se o comando respondido foi apagado: tenta sem apontar para ele antes de falar com todos.
  if (payload.reply_parameters && /repl(y|ied)/i.test((refusal as TelegramError).description)) {
    try {
      return await post({ ...personal, reply_parameters: undefined });
    } catch (error) {
      if (!isPermanent(error)) throw error;
      refusal = error;
    }
  }
  const chatId = Number(payload.chat_id);
  if (!refusedIn.has(chatId)) {
    refusedIn.add(chatId);
    console.warn(`[Efêmeras] O chat ${chatId} recusou a resposta visível só para quem pediu; ela saiu para todos. O bot é administrador do grupo?`, (refusal as TelegramError).description);
  }
  return onRefusal();
}

function repliesTo(messageId: number, { reply_parameters: reply }: { reply_parameters?: unknown }): boolean {
  const target = typeof reply === 'string' ? JSON.parse(reply) as unknown : reply;
  return (target as { message_id?: number } | undefined)?.message_id === messageId;
}

/**
 * Daqui até o fim deste update, toda resposta ao comando no grupo fica visível só para quem o enviou. O que não aponta para o comando
 * (avisos ao grupo, logs) continua público: veja `announceHtml`. O Telegraf cria um `ctx.telegram` por update, então os outros
 * chamados não são afetados.
 *
 * `isSensitive`: a resposta tem dados da pessoa. Se o Telegram não puder escondê-la, sai no lugar um aviso com o caminho do privado.
 */
export function replyOnlyToSender(ctx: Context, isSensitive = false): void {
  const { chat, from, message, telegram } = ctx;
  if (!from || !message || !chat || chat.type === 'private' || ctx.state.repliesOnlyToSender) return;
  ctx.state.repliesOnlyToSender = true;
  const original = telegram.callApi.bind(telegram) as unknown as (method: string, payload: object, options?: object) => Promise<unknown>;
  let notice: Promise<unknown> | undefined;
  // Uma resposta em várias partes gera um aviso só.
  const askForPrivate = () => notice ??= original('sendMessage', {
    chat_id: chat.id, parse_mode: 'HTML', text: '🔒 Esta resposta tem dados seus e eu não consigo mostrá-la só para você neste grupo. Repita o comando no meu privado.',
    reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
    reply_markup: { inline_keyboard: [[{ text: '💬 Abrir privado', url: privateLink(ctx) }]] },
  });
  const wrapped = (method: string, payload: Record<string, unknown>, options?: object) =>
    SENDS.has(method) && Number(payload.chat_id) === chat.id && repliesTo(message.message_id, payload)
      ? sendEphemeral(payload, { userId: from.id }, (fields) => original(method, fields, options), isSensitive ? askForPrivate : undefined) : original(method, payload, options);
  telegram.callApi = wrapped as unknown as typeof telegram.callApi;
}

/** Mensagem visível só para quem tocou no botão, que se edita por outro método. */
export function ephemeralIdOf(ctx: Context): number | undefined {
  return (ctx.callbackQuery?.message as { ephemeral_message_id?: number } | undefined)?.ephemeral_message_id;
}

export const editEphemeralText = (ctx: Context, ephemeralId: number, text: string, extra: object, isCaption = false): Promise<unknown> =>
  callTelegram(ctx.telegram, isCaption ? 'editEphemeralMessageCaption' : 'editEphemeralMessageText', { chat_id: ctx.chat!.id, receiver_user_id: ctx.from!.id, ephemeral_message_id: ephemeralId, [isCaption ? 'caption' : 'text']: text, ...extra });
