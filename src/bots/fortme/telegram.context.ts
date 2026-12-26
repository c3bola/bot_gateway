import crypto from 'crypto';
import { Context } from 'telegraf';
import { IncomingMessage, mediaOf, messageOf, repliedMessage } from '../../core/telegram/message';
import { FortmeRequestContext } from './api.types';

const FORWARDED_MEDIA = ['photo', 'video', 'animation'] as const;

/** Dados do Telegram que a API usa para decidir a resposta. Em botões, a mensagem respondida é a que abriu o menu. */
export function buildContext(ctx: Context, botId: string, input: { args?: string; callbackData?: string; isAddressed?: boolean }): FortmeRequestContext | null {
  const { chat, from } = ctx;
  if (!chat || !from) return null;
  const message = messageOf(ctx) ?? (ctx.callbackQuery?.message as IncomingMessage | undefined);
  const replied = message ? repliedMessage(message) : undefined;
  const media = mediaOf(replied);
  const mediaType = FORWARDED_MEDIA.find((type) => type === media?.type);
  return {
    botId,
    telegramUserId: from.id,
    telegramChatId: chat.id,
    chatType: chat.type,
    correlationId: crypto.randomUUID(),
    telegramMessageId: message?.message_id || undefined,
    chatTitle: 'title' in chat ? chat.title : undefined,
    chatUsername: 'username' in chat ? chat.username : undefined,
    chatIsForum: 'is_forum' in chat ? Boolean(chat.is_forum) : undefined,
    username: from.username,
    displayName: [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username,
    repliedMessageId: replied?.message_id,
    repliedUserId: replied?.from?.id,
    repliedUserIsBot: replied?.from?.is_bot,
    repliedUsername: replied?.from?.username,
    repliedDisplayName: replied?.from && [replied.from.first_name, replied.from.last_name].filter(Boolean).join(' '),
    repliedText: replied?.text ?? replied?.caption,
    telegramPhotoFileId: mediaType && media?.fileId,
    telegramMediaType: mediaType,
    arguments: input.args || undefined,
    callbackData: input.callbackData,
    isAddressed: input.isAddressed,
  };
}
