import { Context } from 'telegraf';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
/** Arquivo enviado por aqui, e não um `file_id` ou endereço. */
export const isUpload = (value: unknown): boolean => isObject(value) && ('source' in value || 'url' in value);

/**
 * Num envio com arquivo o Telegraf monta um formulário e descarta sem erro os campos que não conhece: a mensagem sai sem responder a
 * ninguém. Em texto, o Telegram aceita o campo dos dois jeitos.
 */
export function replyParameters(messageId: number, withUpload: boolean): { message_id: number; allow_sending_without_reply: boolean } {
  const reply = { message_id: messageId, allow_sending_without_reply: true };
  return withUpload ? JSON.stringify(reply) as unknown as typeof reply : reply;
}

/**
 * Tudo que um comando enviar à própria conversa responde à mensagem dele, em grupos e no privado, sem depender de cada comando lembrar.
 * Quem já aponta outra mensagem fica como está. O Telegraf cria um `ctx.telegram` por update, então os outros chamados não são afetados.
 */
export function replyToCommand(ctx: Context): void {
  const { chat, message, telegram } = ctx;
  if (!chat || !message) return;
  const original = telegram.callApi.bind(telegram) as unknown as (method: string, payload: object, options?: object) => Promise<unknown>;
  const wrapped = (method: string, payload: Record<string, unknown>, options?: object) => {
    const isAnswer = (/^send(?!ChatAction)/.test(method) || method === 'copyMessage') && Number(payload.chat_id) === chat.id && !('reply_parameters' in payload);
    return original(method, isAnswer ? { ...payload, reply_parameters: replyParameters(message.message_id, Object.values(payload).some(isUpload)) } : payload, options);
  };
  telegram.callApi = wrapped as unknown as typeof telegram.callApi;
}
