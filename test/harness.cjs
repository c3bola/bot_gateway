// Telegram e Redis de mentira: os testes nunca falam com serviços reais.
const http = require('node:http');
const querystring = require('node:querystring');

const telegram = { calls: [], members: new Map(), chats: new Map(), admins: [], failures: [], lastMessageId: 1000 };

/** Trata multipart só o suficiente para os testes: campos viram texto e arquivos viram `[arquivo]`. */
function parseMultipart(body, boundary) {
  const fields = {};
  for (const part of body.toString('latin1').split(`--${boundary}`)) {
    const match = /name="([^"]+)"(; filename="[^"]*")?[\s\S]*?\r\n\r\n([\s\S]*)\r\n$/.exec(part);
    if (match) fields[match[1]] = match[2] ? '[arquivo]' : Buffer.from(match[3], 'latin1').toString('utf8');
  }
  return fields;
}

function answer(method, payload) {
  const chat = { id: Number(payload.chat_id), type: Number(payload.chat_id) > 0 ? 'private' : 'supergroup' };
  if (/^(send|copy|edit)/.test(method) && method !== 'sendChatAction') {
    const message = { message_id: Number(payload.message_id) || ++telegram.lastMessageId, date: 1, chat };
    if (method === 'sendPhoto') message.photo = [{ file_id: 'foto-pequena' }, { file_id: 'foto-enviada' }];
    if (method === 'sendDocument') message.document = { file_id: 'arquivo-enviado' };
    if (method === 'sendMediaGroup') {
      return (typeof payload.media === 'string' ? JSON.parse(payload.media) : payload.media).map(({ type }, index) => ({ message_id: index ? ++telegram.lastMessageId : message.message_id, date: 1, chat, ...(type === 'photo' ? { photo: [{ file_id: `foto-${index}` }] } : { document: { file_id: `arquivo-${index}` } }) }));
    }
    return message;
  }
  if (method === 'getChatMember') return telegram.members.get(`${payload.chat_id}:${payload.user_id}`) ?? { status: 'member', user: { id: payload.user_id } };
  if (method === 'getChatAdministrators') return telegram.admins;
  if (method === 'createChatInviteLink') return { invite_link: telegram.inviteLink ?? 'https://t.me/+teste' };
  if (method === 'createForumTopic') return { message_thread_id: ++telegram.lastMessageId, name: payload.name };
  if (/^getChatMembers?Count$/.test(method)) return 10;
  if (method === 'getCustomEmojiStickers') return telegram.stickers.custom;
  if (method === 'getStickerSet') return telegram.stickers.set;
  if (method === 'getFile') return { file_id: payload.file_id, file_path: 'photos/arte.png' };
  if (method === 'getChat') return telegram.chats.get(Number(payload.chat_id)) ?? chat;
  return true;
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const server = http.createServer((request, response) => {
  if (request.url.startsWith('/file/')) return response.end(PNG);
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk)).on('end', () => {
    const method = request.url.split('/').at(-1);
    const body = Buffer.concat(chunks);
    const type = request.headers['content-type'] ?? '';
    const payload = type.includes('multipart') ? parseMultipart(body, /boundary=(.+)$/.exec(type)[1])
      : type.includes('json') ? JSON.parse(body.toString() || '{}') : querystring.parse(body.toString());
    telegram.calls.push({ method, payload, sender: /\/bot(\d+):/.exec(request.url)?.[1] });
    const failure = telegram.failures.findIndex((item) => item.method === method);
    const [error] = failure >= 0 ? telegram.failures.splice(failure, 1) : [];
    response.writeHead(error ? error.code : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(error ? { ok: false, error_code: error.code, description: error.description, parameters: error.parameters } : { ok: true, result: answer(method, payload) }));
  });
});

const store = new Map();
function stubRedis() {
  const { redisClient } = require('../dist/core/redis.js');
  Object.assign(redisClient, {
    get: async (key) => store.get(key) ?? null,
    set: async (key, value, options) => (options?.NX && store.has(key) ? null : (store.set(key, value), 'OK')),
    del: async (key) => Number(store.delete(key)),
    hIncrBy: async (key, field, value) => { const hash = { ...store.get(key) }; hash[field] = String(Number(hash[field] ?? 0) + value); store.set(key, hash); return Number(hash[field]); },
    hGetAll: async (key) => store.get(key) ?? {},
    expire: async () => 1,
  });
  return store;
}

async function start(env = {}) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  Object.assign(process.env, { NODE_ENV: 'test', GATEWAY_SECRET: 'segredo', TELEGRAM_API_ROOT: `http://127.0.0.1:${server.address().port}`, LOGGER_BOT_TOKEN: '2:registrador', ...env });
  stubRedis();
}

const stop = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
/** Chamadas ao Telegram desde a última leitura. */
const takeCalls = () => telegram.calls.splice(0);

/** Monta um bot como o BotRegistry faz, sem webhook. */
function createBot(id, setup) {
  const { Telegraf } = require('telegraf');
  const { BotRuntime } = require('../dist/core/api/runtime.js');
  const bot = new Telegraf('1:token', { telegram: { apiRoot: process.env.TELEGRAM_API_ROOT, webhookReply: false } });
  bot.botInfo = { id: 1, is_bot: true, first_name: 'Bot', username: 'TesteBot' };
  bot.catch((error) => { throw error; });
  const runtime = new BotRuntime(id);
  require('../dist/core/actor.js').registerActor(bot);
  require('../dist/core/telegram/blockedChats.js').registerBlockedChats(bot, runtime);
  require('../dist/core/telegram/lifecycle.js').registerLifecycle(bot, runtime);
  const { runningBots } = require('../dist/core/running.js');
  runningBots.set(id, { id, kind: id, telegraf: bot, runtime, status: 'online' });
  const schedules = setup(bot, runtime);
  for (const schedule of schedules) void schedule.stop();
  return { bot, runtime, schedules };
}

let updateId = 0;
let messageId = 0;
const nextMessageId = () => ++messageId;
const message = (chat, from, fields) => ({ update_id: ++updateId, message: { message_id: nextMessageId(), date: Math.floor(Date.now() / 1000), chat, from, ...fields } });
const click = (chat, from, data, fields = {}) => ({ update_id: ++updateId, callback_query: { id: String(updateId), from, chat_instance: '1', data, message: { message_id: nextMessageId(), date: 1, chat, ...fields } } });

module.exports = { telegram, store, start, stop, takeCalls, createBot, message, click, nextMessageId };
