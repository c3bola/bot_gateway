import { Context, Input } from 'telegraf';
import type { InlineKeyboardButton } from 'telegraf/types';
import { apiAssetUrl, isApiAsset } from '../api/client';
import { BotContext, CommandAccess, CommandResponseButton } from '../api/types';
import { esc, fullName, mentionUser } from './html';
import { IncomingMessage, threadOf, toUser } from './message';
import { renderTemplate, sendTemplate } from './templates';

function buildConfiguredButtons(items?: CommandResponseButton[]): InlineKeyboardButton[][] {
  if (!Array.isArray(items) || !items.length) return [];
  const rows = new Map<number, InlineKeyboardButton[]>();
  items.forEach((item, index) => {
    const label = item.text?.trim();
    const value = item.value?.trim();
    if (!label || !value) return;
    const button: InlineKeyboardButton & { style?: string } = item.type === 'url'
      ? { text: label, url: value }
      : { text: label, callback_data: value.slice(0, 64) };
    if (item.color && item.color !== 'default') button.style = item.color;
    const row = typeof item.row === 'number' && Number.isInteger(item.row) && item.row >= 0 ? item.row : index;
    const list = rows.get(row) ?? [];
    list.push(button);
    rows.set(row, list);
  });
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, list]) => list);
}

/** Comandos criados no painel não têm código: a resposta é o texto, imagem e botões configurados lá. */
export async function answerCustomCommand(ctx: Context, message: IncomingMessage, context: BotContext, access: CommandAccess): Promise<void> {
  const cfg = access.responseConfig ?? {};
  const textEnabled = cfg.textEnabled !== false;
  const imageEnabled = cfg.imageEnabled !== false;
  const buttonsEnabled = cfg.buttonsEnabled !== false;
  const rawText = textEnabled ? (cfg.text ?? access.responseText ?? '') : '';
  const rawMedia = imageEnabled ? (cfg.mediaUrl ?? access.responseMediaUrl ?? null) : null;
  if (!rawText && !rawMedia) return;

  const user = toUser(ctx.from!);
  const rendered = renderTemplate(rawText, {
    user: mentionUser(user), username: user.username ? `@${user.username}` : esc(fullName(user)), userid: user.id, group: esc(context.communityName ?? 'conversa privada'),
  });
  const extraButtons = buildConfiguredButtons(cfg.buttons);
  const buttons = !buttonsEnabled ? [] : extraButtons.length
    ? (cfg.buttonsMode === 'replace' ? extraButtons : [...rendered.buttons, ...extraButtons])
    : rendered.buttons;
  const media = rawMedia ? { type: 'photo' as const, fileId: await loadImage(rawMedia) } : null;
  await sendTemplate(ctx.telegram, message.chat.id, { html: rendered.html, buttons, media }, { replyTo: message.message_id, threadId: threadOf(message) });
}

/** Imagens da própria API podem não ser visíveis para o Telegram: o gateway baixa e envia. */
export async function loadImage(url: string) {
  if (!isApiAsset(url)) return Input.fromURL(url);
  const response = await fetch(apiAssetUrl(url));
  if (!response.ok) throw new Error(`A imagem ${url} não está disponível (HTTP ${response.status}).`);
  return Input.fromBuffer(Buffer.from(await response.arrayBuffer()), 'imagem.jpg');
}
