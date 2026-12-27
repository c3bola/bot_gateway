import { Context } from 'telegraf';
import { ApiError, apiRequest } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { describeError } from '../../core/telegram/commands';
import { replyOnlyToSender } from '../../core/telegram/ephemeral';
import { esc } from '../../core/telegram/html';
import { messageOf, ParsedCommand, replyHtml } from '../../core/telegram/message';
import { FortmeApiResponse, FortmeRequestContext } from './api.types';
import { rememberPending } from './fortme.jobs';
import { buildContext } from './telegram.context';
import { applyToMessage, commandMessageId, sendResponse } from './telegram.response';
import { remove } from './telegram.sender';

/** Encaminha qualquer comando à API, que conhece os gatilhos e apelidos. Devolve `false` se a API não o atende. */
export async function handleCommand(ctx: Context, runtime: BotRuntime, command: ParsedCommand, api: string): Promise<boolean> {
  const payload = buildContext(ctx, runtime.botId, { args: command.args, isAddressed: command.isAddressed });
  if (!payload) return true;
  try {
    const result = await apiRequest<FortmeApiResponse>('POST', `${api}/commands/${encodeURIComponent(command.name)}`, payload, payload.correlationId);
    if (result.status === 'processing') await sendPending(ctx, payload, result);
    else if (result.response) await sendResponse(ctx, result.response);
    else if (result.error) {
      replyOnlyToSender(ctx);
      await replyHtml(ctx, `❌ ${esc(result.error)}`);
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return false;
    replyOnlyToSender(ctx);
    await replyHtml(ctx, describeError(error)).catch(() => undefined);
    if (!(error instanceof ApiError && error.isUserFacing)) throw error;
  }
  return true;
}

export async function handleCallback(ctx: Context, runtime: BotRuntime, callbackData: string, api: string): Promise<void> {
  const payload = buildContext(ctx, runtime.botId, { callbackData });
  if (!payload) return;
  try {
    const result = await apiRequest<FortmeApiResponse>('POST', `${api}/callbacks`, payload, payload.correlationId);
    if (result.status === 'processing') {
      await ctx.answerCbQuery().catch(() => undefined);
      await sendPending(ctx, payload, result);
    } else if (result.response) await applyToMessage(ctx, result.response);
    else await ctx.answerCbQuery(result.error?.slice(0, 200), { show_alert: Boolean(result.error) });
  } catch (error) {
    await ctx.answerCbQuery(error instanceof ApiError && error.isUserFacing ? error.message.slice(0, 200) : describeError(error), { show_alert: true }).catch(() => undefined);
    if (!(error instanceof ApiError && error.isUserFacing)) throw error;
  }
}

/** Mostra a espera e informa à API qual mensagem trocar pela imagem. Se a imagem já saiu, a espera é apagada. */
async function sendPending(ctx: Context, payload: FortmeRequestContext, result: FortmeApiResponse): Promise<void> {
  if (!result.jobId || !result.response) return;
  const message = messageOf(ctx) ?? (ctx.callbackQuery?.message as ReturnType<typeof messageOf>);
  const threadId = message?.is_topic_message ? message.message_thread_id : undefined;
  // Salva o threadId imediatamente antes do envio para não perdê-lo se o worker entregar antes da resposta.
  if (threadId !== undefined) await rememberPending(result.jobId, { threadId });
  const sent = await sendResponse(ctx, result.response);
  if (!sent) return;
  await rememberPending(result.jobId, { threadId, ephemeralId: sent.ephemeral_message_id });
  const { discard } = await apiRequest<{ discard: boolean }>('POST', `/fortme/internal/jobs/${encodeURIComponent(result.jobId)}/temporary-message`, {
    jobId: result.jobId, botId: payload.botId, chatId: payload.telegramChatId, userId: payload.telegramUserId, commandMessageId: commandMessageId(ctx),
    temporaryMessageId: sent.ephemeral_message_id ?? sent.message_id,
  }, payload.correlationId);
  if (discard) await remove(ctx.telegram, { chatId: payload.telegramChatId, messageId: sent.message_id, ephemeralId: sent.ephemeral_message_id, userId: payload.telegramUserId });
}
