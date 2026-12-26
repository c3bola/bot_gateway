import { Context } from 'telegraf';
import { callTelegram, isPermanent } from './message';

/** Envios que aceitam `receiver_user_id`: a mensagem aparece só para essa pessoa no grupo. */
const SENDS = new Set(['sendMessage', 'sendPhoto', 'sendVideo', 'sendAnimation', 'sendDocument', 'sendAudio', 'sendVoice', 'sendSticker']);

/**
 * Daqui até o fim deste update, tudo que o bot enviar ao grupo atual fica visível só para quem o chamou.
 * O Telegraf cria um `ctx.telegram` por update, então os outros chamados não são afetados.
 * Se o Telegram recusar essa forma, a mensagem sai normal: melhor todos verem do que ninguém.
 */
export function replyOnlyToSender(ctx: Context): void {
  const { chat, from, telegram } = ctx;
  if (!from || !chat || chat.type === 'private') return;
  const original = telegram.callApi.bind(telegram) as unknown as (method: string, payload: object, options?: object) => Promise<unknown>;
  const wrapped = async (method: string, payload: { chat_id?: number | string }, options?: object) => {
    if (!SENDS.has(method) || Number(payload.chat_id) !== chat.id) return original(method, payload, options);
    try {
      return await original(method, { ...payload, receiver_user_id: from.id }, options);
    } catch (error) {
      if (!isPermanent(error)) throw error;
      return original(method, payload, options);
    }
  };
  telegram.callApi = wrapped as unknown as typeof telegram.callApi;
}

/** Mensagem visível só para quem tocou no botão, que se edita por outro método. */
export function ephemeralIdOf(ctx: Context): number | undefined {
  return (ctx.callbackQuery?.message as { ephemeral_message_id?: number } | undefined)?.ephemeral_message_id;
}

export const editEphemeralText = (ctx: Context, ephemeralId: number, text: string, extra: object): Promise<unknown> =>
  callTelegram(ctx.telegram, 'editEphemeralMessageText', { chat_id: ctx.chat!.id, receiver_user_id: ctx.from!.id, ephemeral_message_id: ephemeralId, text, ...extra });
