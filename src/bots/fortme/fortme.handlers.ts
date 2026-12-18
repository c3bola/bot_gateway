import { Context } from 'telegraf';
import { ApiError, apiRequest } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { describeError } from '../../core/telegram/commands';
import { esc } from '../../core/telegram/html';
import { messageOf, ParsedCommand, replyHtml, toChat, toUser } from '../../core/telegram/message';
import { FortmeApiResponse, FortmeRequestContext } from './api.types';
import { rememberPending } from './fortme.jobs';
import { buildContext } from './telegram.context';
import { applyToMessage, sendResponse } from './telegram.response';
import { remove } from './telegram.sender';

/** Comandos em que a foto respondida vira arquivo da API. */
const IMAGE_COMMANDS = new Set(['addelemental', 'setelemental']);

/** Encaminha qualquer comando à API, que conhece os gatilhos e apelidos. Devolve `false` se a API não o atende. */
export async function handleCommand(ctx: Context, runtime: BotRuntime, command: ParsedCommand): Promise<boolean> {
  const payload = buildContext(ctx, runtime.botId, { args: command.args });
  if (!payload) return true;
  try {
    if (IMAGE_COMMANDS.has(command.name) && payload.telegramMediaType === 'photo') payload.repliedAssetUrl = await uploadRepliedPhoto(ctx, runtime, payload);
    const result = await apiRequest<FortmeApiResponse>('POST', `/fortme/commands/${encodeURIComponent(command.name)}`, payload, payload.correlationId);
    if (result.status === 'processing') await sendPending(ctx, payload, result, payload.telegramMessageId);
    else if (result.response) await sendResponse(ctx, result.response);
    else if (result.error) await replyHtml(ctx, `❌ ${esc(result.error)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return false;
    await replyHtml(ctx, describeError(error)).catch(() => undefined);
    if (!(error instanceof ApiError && error.isUserFacing)) throw error;
  }
  return true;
}

export async function handleCallback(ctx: Context, runtime: BotRuntime, callbackData: string): Promise<void> {
  const payload = buildContext(ctx, runtime.botId, { callbackData });
  if (!payload) return;
  try {
    const result = await apiRequest<FortmeApiResponse>('POST', '/fortme/callbacks', payload, payload.correlationId);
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
async function sendPending(ctx: Context, payload: FortmeRequestContext, result: FortmeApiResponse, commandMessageId?: number): Promise<void> {
  if (!result.jobId || !result.response) return;
  const sent = await sendResponse(ctx, result.response);
  if (!sent) return;
  const message = messageOf(ctx) ?? (ctx.callbackQuery?.message as ReturnType<typeof messageOf>);
  await rememberPending(result.jobId, { threadId: message?.is_topic_message ? message.message_thread_id : undefined, ephemeralId: sent.ephemeral_message_id });
  const { discard } = await apiRequest<{ discard: boolean }>('POST', `/fortme/internal/jobs/${encodeURIComponent(result.jobId)}/temporary-message`, {
    jobId: result.jobId, botId: payload.botId, chatId: payload.telegramChatId, userId: payload.telegramUserId, commandMessageId,
    temporaryMessageId: sent.ephemeral_message_id ?? sent.message_id,
  }, payload.correlationId);
  if (discard) await remove(ctx.telegram, { chatId: payload.telegramChatId, messageId: sent.message_id, ephemeralId: sent.ephemeral_message_id, userId: payload.telegramUserId });
}

/** O arquivo só é baixado se a pessoa administra o bot: a API recusaria o comando de qualquer forma. */
async function uploadRepliedPhoto(ctx: Context, runtime: BotRuntime, payload: FortmeRequestContext): Promise<string | undefined> {
  const { role } = await runtime.context(toUser(ctx.from!), toChat(ctx.chat!));
  if (!role) return undefined;
  const link = await ctx.telegram.getFileLink(payload.telegramPhotoFileId!);
  const response = await fetch(link, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`O Telegram respondeu ${response.status} ao baixar a imagem.`);
  return (await runtime.uploadImage(Buffer.from(await response.arrayBuffer()), link.pathname.split('/').at(-1)!)).url;
}
