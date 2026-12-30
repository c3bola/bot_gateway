import { Telegram, Telegraf } from 'telegraf';
import { apiRequest } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { recall, remember } from '../../core/cache';
import { every, Schedule } from '../../core/jobs/schedule';
import { messagePerson, sleep } from '../../core/telegram/message';
import { setupApiBot } from '../fortme/api-bot';
import { rememberForwards } from './discussion';
import { deliverShopPost, PostResult, ShopPost } from './lojafortnite.delivery';

/** Até dez desenhos, um depois do outro. */
const CHECK_TIMEOUT_MS = 280_000;
const CHECK_SECONDS = 60;
/** A loja, o que entrou depois, o resultado da previsão e a próxima, com folga. */
const MAX_POSTS = 6;
const RETRY_MS = 5 * 60_000;
/** Por quanto tempo uma entrega fica anotada aqui, para não se repetir se a API não conseguir gravá-la. */
const SENT_SECONDS = 3 * 86_400;
const MAX_ALERT_ITEMS = 20;

interface Alert { telegramUserId: number; alertIds: number[]; items: { name: string; price: string | null; bundle: string | null; until: string | null }[] }
interface CheckResponse { post: ShopPost | null; alerts: Alert[] }

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const DAY = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });

export function alertText({ items }: Pick<Alert, 'items'>): string {
  const lines = items.slice(0, MAX_ALERT_ITEMS).map(({ name, price, bundle, until }) => [`• <b>${escapeHtml(name)}</b>`, price ? ` — ${escapeHtml(price)} V-Bucks` : '',
    bundle ? ` <i>(no pacote ${escapeHtml(bundle)})</i>` : '', until ? ` · até ${DAY.format(new Date(until))}` : ''].join(''));
  if (items.length > MAX_ALERT_ITEMS) lines.push(`<i>e mais ${items.length - MAX_ALERT_ITEMS}</i>`);
  return `🔔 <b>Voltou à loja do Fortnite!</b>\n\n${lines.join('\n')}\n\n🖼️ /loja mostra a loja de hoje · /avisos mostra os seus avisos`;
}

/** Publica o que falta e avisa as pessoas. Devolve falso quando algum destino precisa de nova tentativa. */
export async function runShopCheck(telegram: Telegram, botId: string): Promise<boolean> {
  const report = (body: object) => apiRequest('POST', '/lojafortnite-bot/results', { botId, ...body });
  let isComplete = true;
  for (let turn = 0; turn < MAX_POSTS; turn++) {
    const { post, alerts } = await apiRequest<CheckResponse>('POST', '/lojafortnite-bot/check', { botId }, undefined, CHECK_TIMEOUT_MS);
    if (post) {
      const { kind, shopDate, revision } = post;
      const record = (results: PostResult[]) => {
        const targets = results.filter(({ ok, permanent }) => ok || permanent).map(({ key, messageId, fileStatus }) => ({ key, ...(messageId ? { messageId } : {}), ...(fileStatus ? { fileStatus } : {}) }));
        return targets.length ? report({ post: { kind, shopDate, revision, targets } }) : undefined;
      };
      const noteOf = (key: string) => `post:${botId}:${kind}:${shopDate}:${revision}:${key}`;
      const sent: PostResult[] = [];
      for (const { key } of post.targets) {
        const messageId = await recall(noteOf(key));
        if (messageId) sent.push({ key, ok: true, messageId: Number(messageId) });
      }
      if (sent.length) console.warn(`[Loja Fortnite] ${kind} de ${shopDate} já tinha saído em ${sent.length} destino(s): só a confirmação é repetida.`);
      let isRecorded = false;
      const fresh = await deliverShopPost(telegram, { ...post, targets: post.targets.filter(({ key }) => !sent.some((item) => item.key === key)) }, async (posted) => {
        // Antes de confirmar: se a API recusar a confirmação, a próxima conferência não publica outra vez.
        for (const { key, ok, permanent, messageId } of posted) if (ok || permanent) await remember(noteOf(key), String(messageId ?? 0), SENT_SECONDS);
        isRecorded = await Promise.resolve(record([...sent, ...posted])).then(() => true, () => false);
      });
      const results = [...sent, ...fresh];
      if (post.fileMode !== 'off' || !isRecorded) await record(results);
      isComplete = results.every(({ ok, permanent }) => ok || permanent);
      console.log(`[Loja Fortnite] ${kind} de ${shopDate} publicada: ${results.filter(({ ok }) => ok).length}/${post.targets.length} destinos.`);
    }
    // Confirmado a cada pessoa: uma queda no meio não repete o aviso.
    for (const alert of alerts) {
      const { sent, permanent, retryAfter } = await messagePerson(telegram, alert.telegramUserId, alertText(alert));
      if (sent || permanent) await report({ alertIds: alert.alertIds });
      if (retryAfter) await sleep(retryAfter * 1000);
      await sleep(120);
    }
    if (!post || !isComplete) break;
  }
  return isComplete;
}

export function setupLojafortnite(bot: Telegraf, runtime: BotRuntime): Schedule[] {
  bot.use(rememberForwards);
  setupApiBot(bot, runtime, '/lojafortnite-bot');
  if (runtime.isCopy) return [];
  let retryAt = 0;
  return [every(CHECK_SECONDS, `lojafortnite:${runtime.botId}`, async () => {
    if (Date.now() < retryAt) return;
    let isComplete = false;
    try {
      isComplete = await runShopCheck(bot.telegram, runtime.botId);
    } finally {
      // Cada tentativa desenha tudo de novo: uma falha do Telegram ou da API espera um pouco.
      if (!isComplete) retryAt = Date.now() + RETRY_MS;
    }
  }, 30)];
}
