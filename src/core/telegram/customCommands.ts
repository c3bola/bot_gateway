import { Context, Input } from 'telegraf';
import { apiAssetUrl, isApiAsset } from '../api/client';
import { BotContext, CommandAccess } from '../api/types';
import { esc, fullName, mentionUser } from './html';
import { IncomingMessage, threadOf, toUser } from './message';
import { renderTemplate, sendTemplate } from './templates';

/** Comandos criados no painel não têm código: a resposta é o texto e a imagem configurados lá. */
export async function answerCustomCommand(ctx: Context, message: IncomingMessage, context: BotContext, access: CommandAccess): Promise<void> {
  if (!access.responseText && !access.responseMediaUrl) return;
  const user = toUser(ctx.from!);
  const { html, buttons } = renderTemplate(access.responseText ?? '', {
    user: mentionUser(user), username: user.username ? `@${user.username}` : esc(fullName(user)), userid: user.id, group: esc(context.communityName ?? 'conversa privada') });
  const media = access.responseMediaUrl ? { type: 'photo' as const, fileId: await loadImage(access.responseMediaUrl) } : null;
  await sendTemplate(ctx.telegram, message.chat.id, { html, buttons, media }, { replyTo: message.message_id, threadId: threadOf(message) });
}

/** Imagens da própria API podem não ser visíveis para o Telegram: o gateway baixa e envia. */
export async function loadImage(url: string) {
  if (!isApiAsset(url)) return Input.fromURL(url);
  const response = await fetch(apiAssetUrl(url));
  if (!response.ok) throw new Error(`A imagem ${url} não está disponível (HTTP ${response.status}).`);
  return Input.fromBuffer(Buffer.from(await response.arrayBuffer()), 'imagem.jpg');
}
