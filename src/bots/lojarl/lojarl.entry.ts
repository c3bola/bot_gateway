import { Telegram, Telegraf } from 'telegraf';
import { apiRequest } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { recall, remember } from '../../core/cache';
import { every, Schedule } from '../../core/jobs/schedule';
import { callTelegram, isPermanent, messagePerson, sleep, withRetry } from '../../core/telegram/message';
import { setupApiBot } from '../fortme/api-bot';

export interface LojarlPostTarget {
  key: string;
  chatId: number;
  threadId?: number;
}

export interface LojarlPostPayload {
  /** HTML que já cabe no limite do Telegram: a API confere pelo texto visível, e cortar aqui partiria uma tag. */
  caption: string;
  imagesBase64: string[];
  targets: LojarlPostTarget[];
}

/** Até dez desenhos, um depois do outro. */
const CHECK_TIMEOUT_MS = 120_000;
/** Por quanto tempo uma entrega fica anotada aqui, para não se repetir se a API não conseguir gravá-la. */
const SENT_SECONDS = 3 * 86_400;

interface AlertMatch { alertId: number; itemKeys: string[] }
interface RotationAlert {
  telegramUserId: number;
  matches: AlertMatch[];
  items: { name: string; paint: string | null; price: string; section: string }[];
}

/** `permanent`: o Telegram recusou de vez (bot removido, tópico apagado); repetir não adianta. */
interface PostResult { key: string; ok: boolean; permanent?: boolean; error?: string }

interface RotationCheckResponse {
  changed: boolean;
  fingerprint: string | null;
  shopDate: string | null;
  caption: string | null;
  imagesBase64: string[];
  targets: LojarlPostTarget[];
  alerts: RotationAlert[];
  attributionUrl: string;
}

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Envia a(s) imagem(ns) desenhada(s) no Fabric para cada canal/grupo configurado. */
export async function deliverLojarlShopPost(
  telegram: Telegram,
  payload: LojarlPostPayload,
): Promise<{ delivered: number; failed: number; results: PostResult[] }> {
  const buffers = (payload.imagesBase64 ?? []).map((b64, index) => ({
    source: Buffer.from(b64, 'base64'),
    filename: `loja-rocket-league-${index + 1}.jpg`,
  }));
  const results: PostResult[] = [];

  for (const target of payload.targets ?? []) {
    try {
      if (buffers.length === 1) {
        await withRetry(() => callTelegram(telegram, 'sendPhoto', {
          chat_id: target.chatId,
          message_thread_id: target.threadId,
          photo: buffers[0],
          caption: payload.caption,
          parse_mode: 'HTML',
        }));
      } else if (buffers.length > 1) {
        await withRetry(() => callTelegram(telegram, 'sendMediaGroup', {
          chat_id: target.chatId,
          message_thread_id: target.threadId,
          media: buffers.slice(0, 10).map((file, idx) => ({
            type: 'photo',
            media: file,
            ...(idx === 0 ? { caption: payload.caption, parse_mode: 'HTML' } : {}),
          })),
        }));
      } else {
        await withRetry(() => callTelegram(telegram, 'sendMessage', {
          chat_id: target.chatId,
          message_thread_id: target.threadId,
          text: payload.caption,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        }));
      }
      results.push({ key: target.key, ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[LojaRL] Falha ao postar em ${target.key}:`, message);
      results.push({ key: target.key, ok: false, permanent: isPermanent(error), error: message });
    }
    await sleep(250);
  }

  const delivered = results.filter((r) => r.ok).length;
  return { delivered, failed: results.length - delivered, results };
}

export async function runRotationCheck(telegram: Telegram, botId: string): Promise<void> {
  const check = await apiRequest<RotationCheckResponse>('POST', '/lojarl-bot/rotation-check', { botId }, undefined, CHECK_TIMEOUT_MS);
  if (!check.changed || !check.fingerprint) return;
  // Confirmado a cada entrega: uma queda no meio não repete o que já saiu, e o que não saiu volta na próxima conferência.
  const record = (targets: string[], alerts: AlertMatch[]) =>
    apiRequest('POST', '/lojarl-bot/rotation-results', { botId, fingerprint: check.fingerprint, shopDate: check.shopDate, targets, alerts });

  if (check.targets.length && check.caption) {
    const noteOf = (key: string) => `post:${botId}:${check.fingerprint}:${key}`;
    const sent = new Set<string>();
    for (const { key } of check.targets) if (await recall(noteOf(key))) sent.add(key);
    const result = await deliverLojarlShopPost(telegram, {
      caption: check.caption,
      imagesBase64: check.imagesBase64,
      targets: check.targets.filter(({ key }) => !sent.has(key)),
    });
    const done = result.results.filter(({ ok, permanent }) => ok || permanent).map(({ key }) => key);
    // Antes de confirmar: se a API recusar a confirmação, a próxima conferência só tenta gravar de novo.
    for (const key of done) await remember(noteOf(key), '1', SENT_SECONDS);
    if (sent.size) console.warn(`[LojaRL] ${sent.size} destino(s) já tinham recebido a rotação ${check.fingerprint}: só a confirmação foi repetida.`);
    if (sent.size || done.length) await record([...sent, ...done], []);
    console.log(`[LojaRL] Rotação ${check.fingerprint} publicada: ${result.delivered}/${check.targets.length} destinos.`);
  }

  for (const alert of check.alerts) {
    const lines = alert.items.map((item) => {
      const paint = item.paint ? ` (${escapeHtml(item.paint)})` : '';
      return `• <b>${escapeHtml(item.name)}</b>${paint} — <code>${escapeHtml(item.price)}</code> <i>(${escapeHtml(item.section)})</i>`;
    });
    const body = [
      '🔔 <b>Alerta da Loja Rocket League!</b>',
      'Um ou mais itens dos seus alertas entraram na loja agora:\n',
      lines.join('\n'),
      `\nUse <code>/loja</code> ou <code>/secoes</code> para conferir!\n📊 <a href="${escapeHtml(check.attributionUrl)}">Data from itemshop.gg</a>`,
    ].join('\n');
    const { sent, permanent, retryAfter } = await messagePerson(telegram, alert.telegramUserId, body);
    if (sent || permanent) await record([], alert.matches);
    if (retryAfter) await sleep(retryAfter * 1000);
    await sleep(120);
  }
}

export function setupLojarl(bot: Telegraf, runtime: BotRuntime): Schedule[] {
  setupApiBot(bot, runtime, '/lojarl-bot');
  if (runtime.isCopy) return [];
  return [
    every(180, `lojarl-rotation:${runtime.botId}`, () => runRotationCheck(bot.telegram, runtime.botId), 45),
  ];
}
