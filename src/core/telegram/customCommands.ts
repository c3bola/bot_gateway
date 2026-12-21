import { Context, Input, Telegram } from 'telegraf';
import { apiAssetUrl, isApiAsset } from '../api/client';
import { BotRuntime } from '../api/runtime';
import { BotContext, CommandAccess, CommandResponse } from '../api/types';
import { esc, fullName, mentionUser } from './html';
import { IncomingMessage, SendOptions, threadOf, toUser } from './message';
import { sendTemplate } from './templates';

/** Dados que todo texto do painel pode usar. */
export const commonValues = (ctx: Context, context: BotContext): Record<string, string | number> => {
  const user = toUser(ctx.from!);
  return { user: mentionUser(user), username: user.username ? `@${esc(user.username)}` : esc(fullName(user)), userid: user.id, group: esc(context.communityName ?? 'conversa privada') };
};

/** Comandos criados no painel não têm código: a resposta é o texto, imagem e botões configurados lá. */
export async function answerCustomCommand(ctx: Context, runtime: BotRuntime, message: IncomingMessage, context: BotContext, access: CommandAccess): Promise<void> {
  const response = await runtime.response(access.trigger.slice(1), { values: commonValues(ctx, context) });
  await sendResponse(ctx.telegram, message.chat.id, response, { replyTo: message.message_id, threadId: threadOf(message) });
}

export async function sendResponse(telegram: Telegram, chatId: number, response: CommandResponse, options: SendOptions = {}): Promise<void> {
  if (response.issues.length) console.warn(`[respostas] Texto do painel com problema: ${response.issues.join(' ')}`);
  if (!response.text && !response.mediaUrl) return;
  const media = response.mediaUrl ? { type: 'photo' as const, fileId: await loadImage(response.mediaUrl) } : null;
  await sendTemplate(telegram, chatId, { html: response.text, buttons: response.buttons, media }, options);
}

/** Arquivo guardado no Telegram ou imagem da biblioteca do painel. */
export const mediaSource = async (value: string) => /^(https?:\/)?\//i.test(value) ? loadImage(value) : value;

/** Imagens da própria API podem não ser visíveis para o Telegram: o gateway baixa e envia. */
export async function loadImage(url: string) {
  if (!isApiAsset(url)) return Input.fromURL(url);
  const response = await fetch(apiAssetUrl(url));
  if (!response.ok) throw new Error(`A imagem ${url} não está disponível (HTTP ${response.status}).`);
  return Input.fromBuffer(Buffer.from(await response.arrayBuffer()), 'imagem.jpg');
}
