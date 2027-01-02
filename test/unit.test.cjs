const assert = require('node:assert/strict');
const { describe, it, before, after, beforeEach } = require('node:test');
const harness = require('./harness.cjs');

before(() => harness.start({ FNBR_API_BASE_URL: 'http://127.0.0.1:9/api/v1' }));
after(harness.stop);
beforeEach(() => { harness.store.clear(); harness.takeCalls(); });

describe('avisos no privado e widgets', () => {
  const { Telegraf } = require('telegraf');
  const bot = () => new Telegraf('1:token', { telegram: { apiRoot: process.env.TELEGRAM_API_ROOT, webhookReply: false } });
  const buttons = [[{ text: '✅ Aceitar', callback_data: 'fc_ok_1', style: 'success' }, { text: '❌ Recusar', callback_data: 'fc_no_1', style: 'danger' }]];
  const link = { text: 'Abrir', url: 'https://fortcards.me' };
  const json = (value) => typeof value === 'string' ? JSON.parse(value) : value;

  it('manda a foto da troca com os botões coloridos e devolve o arquivo', async () => {
    const { messagePerson } = require('../dist/core/telegram/message.js');
    const { telegram } = bot();
    assert.deepEqual(await messagePerson(telegram, 7, '<b>Oi</b>', { link, buttons, photo: { source: Buffer.from('x'), filename: 'troca.jpg' } }), { sent: true, fileId: 'foto-enviada' });
    const [{ method, payload }] = harness.takeCalls();
    assert.deepEqual([method, payload.caption, json(payload.reply_markup).inline_keyboard], ['sendPhoto', '<b>Oi</b>', [...buttons, [link]]]);
  });

  it('uma foto recusada não cala o aviso, e um bloqueio não tenta de novo', async () => {
    const { messagePerson } = require('../dist/core/telegram/message.js');
    const { telegram } = bot();
    harness.telegram.failures.push({ method: 'sendPhoto', code: 400, description: 'Bad Request: wrong file identifier' });
    assert.deepEqual(await messagePerson(telegram, 7, 'Oi', { buttons, photo: 'velho' }), { sent: true });
    assert.deepEqual(harness.takeCalls().map((call) => call.method), ['sendPhoto', 'sendMessage']);
    harness.telegram.failures.push({ method: 'sendPhoto', code: 403, description: 'Forbidden: bot was blocked by the user' });
    assert.equal((await messagePerson(telegram, 7, 'Oi', { photo: 'x' })).permanent, true);
    assert.deepEqual(harness.takeCalls().map((call) => call.method), ['sendPhoto']);
  });

  it('o widget sai como mensagem nova, sem mexer no menu, e a recusa é mostrada', async () => {
    const { applyToMessage } = require('../dist/bots/fortme/telegram.response.js');
    const { telegram } = bot();
    const ctx = { telegram, from: { id: 7 }, chat: { id: 7, type: 'private' }, callbackQuery: { id: '1', message: { message_id: 5, chat: { id: 7 }, text: 'menu' } }, answerCbQuery: async () => true };
    const widget = { type: 'widget', text: '<div>oi</div>', height: 520, caption: 'Legenda' };
    await applyToMessage(ctx, widget);
    const [{ method, payload }, ...others] = harness.takeCalls();
    assert.deepEqual([method, json(payload.html === undefined ? 'null' : JSON.stringify(payload.html)), Number(payload.height), payload.caption, others.length], ['sendWidget', '<div>oi</div>', 520, 'Legenda', 0]);
    harness.telegram.failures.push({ method: 'sendWidget', code: 400, description: 'Bad Request: INPUT_MEDIA_WIDGET_TOO_LARGE' });
    await applyToMessage(ctx, widget);
    const calls = harness.takeCalls();
    assert.deepEqual(calls.map((call) => call.method), ['sendWidget', 'sendMessage']);
    assert.match(calls[1].payload.text, /TOO_LARGE/);
  });
});

describe('leitura do que os administradores digitam', () => {
  const load = () => require('../dist/bots/sorteio/parse.js');

  it('aceita valores com ponto e vírgula', () => {
    const { parseMoney } = load();
    assert.deepEqual(['38', 'R$ 38,50', '1.234,56', '38.50', '1.234', 'abc', ''].map(parseMoney), [38, 38.5, 1234.56, 38.5, 1234, null, null]);
  });

  it('recusa datas que não existem', () => {
    const { parseDate, parseDateTime } = load();
    assert.equal(parseDate('01/12/2026'), '2026-12-01');
    assert.equal(parseDate('31/02/2026'), null);
    assert.equal(parseDateTime('24/12/2026 às 20h'), '2026-12-24T20:00:00-03:00');
    assert.equal(parseDateTime('12/09/2025, 00:34:30'), '2025-09-12T00:34:00-03:00');
    assert.equal(parseDateTime('a definir'), undefined);
  });

  it('lê os três formatos do /sub', () => {
    const { parsePayment } = load();
    assert.deepEqual(parsePayment(''), { months: 1 });
    assert.deepEqual(parsePayment('3#9'), { months: 3, amount: 9 });
    assert.deepEqual(parsePayment('01/12/2026#31/12/2026#50'), { startDate: '2026-12-01', endDate: '2026-12-31', amount: 50 });
    for (const invalid of ['3', '0#9', '1#0', '31/12/2026#01/12/2026#50', 'x#y']) assert.equal(parsePayment(invalid), null, invalid);
  });

  it('extrai os campos da legenda do sorteio', () => {
    assert.deepEqual(load().parseCaption('Título: Skin do mês\nData do Sorteio: 24/12/2026 às 20h\nTipo de Sorteio: Mensal\nValor: R$ 38,50.\nDescrição do Prêmio:\nUma skin'),
      { title: 'Skin do mês', date: '2026-12-24T20:00:00-03:00', type: 'Mensal', cost: 38.5 });
    assert.deepEqual(load().parseCaption('Título: Skin\nData da Ação Promocional: 24/12/2026 às 20h\nTipo de Ação: Mensal'), { title: 'Skin', date: '2026-12-24T20:00:00-03:00', type: 'Mensal', cost: undefined });
  });

  it('identifica os vencedores de um resultado antigo só pelas menções depois do título', () => {
    const { parseResult } = require('../dist/bots/sorteio/giveaway.commands.js');
    const text = '🤩SORTEIO SEMANAL🚨\nParticipantes: 16\nO vencedor é:\nAna\n\nSorteio realizado em: 12/09/2025, 00:34:30';
    const entities = [{ type: 'text_mention', offset: 0, length: 3, user: { id: 5, first_name: 'Adm' } }, { type: 'text_mention', offset: text.indexOf('Ana'), length: 3, user: { id: 7, first_name: 'Ana' } }];
    const result = parseResult({ text, entities });
    assert.deepEqual([result.title, result.drawnAt, result.winners.map((winner) => winner.id)], ['🤩SORTEIO SEMANAL🚨', '2025-09-12T00:34:00-03:00', [7]]);
    assert.equal(parseResult({ text: 'oi' }), null);
  });
});

describe('texto do sorteio', () => {
  const giveaway = (fields) => ({ id: 'a', title: 'Skin', type: 'Mensal', status: 'Ativo', participants: [], description: null, value: null, date: null, drawnAt: null, ...fields });
  const person = (position) => ({ telegramId: position, name: `Pessoa ${position} ${'x'.repeat(60)}`, isWinner: true, position });

  it('cabe na legenda do Telegram mesmo com texto longo e muitos vencedores', () => {
    const { giveawayText } = require('../dist/bots/sorteio/giveaway.messages.js');
    const text = giveawayText(giveaway({ status: 'Finalizado', drawnAt: '2026-12-01T00:00:00Z', description: `Skin ${'y'.repeat(1019)}`, participants: Array.from({ length: 50 }, (_, index) => person(index + 1)) }));
    const visible = text.replace(/<[^>]+>/g, '');
    assert.ok(visible.length <= 1024, `${visible.length} caracteres`);
    assert.match(visible, /e mais 35/);
    assert.match(visible, /Ação realizada em/);
  });

  it('preserva a legenda original e escapa HTML', () => {
    const { giveawayText } = require('../dist/bots/sorteio/giveaway.messages.js');
    assert.equal(giveawayText(giveaway({ description: 'Título: Skin\n<b>Regras</b>' })), 'Título: Skin\n&lt;b&gt;Regras&lt;/b&gt;');
  });
});

describe('mensagens', () => {
  it('ignora comandos endereçados a outro bot', () => {
    const { parseCommand } = require('../dist/core/telegram/message.js');
    assert.deepEqual(parseCommand('/ban@TesteBot 2h spam', 'testebot'), { name: 'ban', args: '2h spam', isAddressed: true });
    assert.equal(parseCommand('/ban 2h', 'testebot').isAddressed, false);
    assert.equal(parseCommand('/ban@OutroBot', 'testebot'), null);
    assert.equal(parseCommand('oi /ban', 'testebot'), null);
  });

  it('responde só a quem pediu, deixa os avisos públicos e volta ao normal se o Telegram recusar', async () => {
    const { Context, Telegram, TelegramError } = require('telegraf');
    const { replyOnlyToSender } = require('../dist/core/telegram/ephemeral.js');
    const { announceHtml, editHtml, replyHtml } = require('../dist/core/telegram/message.js');
    const { replyToCommand } = require('../dist/core/telegram/replies.js');
    const { send } = require('../dist/bots/fortme/telegram.sender.js');
    const run = async (update, reject, action) => {
      const sent = [];
      const telegram = new Telegram('1:x');
      telegram.callApi = async (method, payload) => {
        const personal = payload.ephemeral_message_parameters;
        const receiver = (typeof personal === 'string' ? JSON.parse(personal) : personal)?.receiver_user_id ?? payload.receiver_user_id;
        sent.push([method, payload.chat_id, receiver, ...(payload.reply_parameters ? ['responde'] : [])]);
        if (receiver && reject && (reject !== 'reply' || payload.reply_parameters)) {
          throw new TelegramError({ error_code: 400, description: reject === 'reply' ? 'Bad Request: message to be replied not found' : 'Bad Request: not enough rights' });
        }
        return { message_id: 1 };
      };
      const ctx = new Context({ update_id: 1, ...update }, telegram, { id: 1, username: 'testebot' });
      await action(ctx, telegram);
      return sent;
    };
    const command = { message: { message_id: 5, date: 1, from: { id: 7 }, chat: { id: -10, type: 'supergroup' }, text: '/help' } };
    const talk = async (ctx, telegram) => {
      replyToCommand(ctx);
      replyOnlyToSender(ctx);
      await replyHtml(ctx, 'a');
      await announceHtml(ctx, 'para o grupo');
      await telegram.sendMessage(7, 'b');
    };
    const [notice, other] = [['sendMessage', -10, undefined, 'responde'], ['sendMessage', 7, undefined]];
    assert.deepEqual(await run(command, false, talk), [['sendMessage', -10, 7, 'responde'], notice, other]);
    assert.deepEqual(await run(command, true, talk), [['sendMessage', -10, 7, 'responde'], ['sendMessage', -10, undefined, 'responde'], notice, other]);
    assert.deepEqual(await run(command, 'reply', talk), [['sendMessage', -10, 7, 'responde'], ['sendMessage', -10, 7], notice, other], 'comando apagado: continua só para quem pediu');

    // Com arquivo, o Telegraf só repassa texto: os dois parâmetros vão como JSON.
    let upload;
    await send({ callApi: async (_, payload) => { upload = payload; return { message_id: 0, ephemeral_message_id: 3 }; } },
      { chatId: -10, replyTo: 5, receiverUserId: 7, callbackQueryId: '88' }, { type: 'photo', file: { source: Buffer.from('x'), filename: 'x.png' } });
    assert.deepEqual(JSON.parse(upload.ephemeral_message_parameters), { receiver_user_id: 7, callback_query_id: '88' });
    assert.equal(JSON.parse(upload.reply_parameters).message_id, 5);
    const press = { callback_query: { id: '1', from: { id: 7 }, data: 'x', message: { message_id: 0, ephemeral_message_id: 9, chat: { id: -10, type: 'supergroup' } } } };
    assert.deepEqual(await run(press, false, (ctx) => editHtml(ctx, 'c')), [['editEphemeralMessageText', -10, 7]]);
  });

  it('toda resposta de um comando aponta para ele, também com arquivo enviado e no privado', async () => {
    const { Telegraf } = require('telegraf');
    const { replyToCommand } = require('../dist/core/telegram/replies.js');
    const { sendTemplate } = require('../dist/core/telegram/templates.js');
    const { sendExtra } = require('../dist/core/telegram/message.js');
    const { sendResponse } = require('../dist/bots/fortme/telegram.response.js');
    const media = { type: 'photo', fileId: { source: Buffer.from('imagem') } };
    const run = async (chat, action) => {
      const bot = new Telegraf('1:token', { telegram: { apiRoot: process.env.TELEGRAM_API_ROOT, webhookReply: false } });
      bot.botInfo = { id: 1, is_bot: true, first_name: 'Bot', username: 'TesteBot' };
      bot.use(action);
      harness.takeCalls();
      await bot.handleUpdate(harness.message(chat, { id: 7, first_name: 'Ana' }, { message_id: 77, text: '/help' }));
      return harness.takeCalls().map(({ payload: { reply_parameters: reply } }) => (typeof reply === 'string' ? JSON.parse(reply) : reply)?.message_id);
    };
    for (const chat of [{ id: -10, type: 'supergroup' }, { id: 7, type: 'private' }]) {
      assert.deepEqual(await run(chat, async (ctx) => {
        replyToCommand(ctx);
        await ctx.telegram.sendMessage(chat.id, 'a');
        await ctx.telegram.copyMessage(chat.id, -5, 1);
        await sendTemplate(ctx.telegram, chat.id, { html: 'b', media });
        await ctx.telegram.sendMessage(chat.id, 'aponta outra', sendExtra({ replyTo: 9 }));
        await ctx.telegram.sendMessage(-99, 'outro chat');
      }), [77, 77, 77, 9, undefined]);
      assert.deepEqual(await run(chat, (ctx) => sendResponse(ctx, { type: 'text', text: 'a' })), [77]);
      assert.deepEqual(await run(chat, (ctx) => sendTemplate(ctx.telegram, chat.id, { html: 'b', media }, { replyTo: 77 })), [77]);
    }
  });

  it('divide textos longos em quebras de linha', () => {
    const { splitText } = require('../dist/core/telegram/html.js');
    const lines = Array.from({ length: 300 }, (_, index) => `linha ${index} ${'x'.repeat(30)}`);
    const parts = splitText(lines);
    assert.ok(parts.length > 1 && parts.every((part) => part.length <= 4000));
    assert.equal(parts.join('\n'), lines.join('\n'));
  });

  it('espera o tempo pedido pelo Telegram e repete uma vez', async () => {
    const { Telegram } = require('telegraf');
    const { sendPrivate } = require('../dist/core/telegram/message.js');
    const telegram = new Telegram('1:token', { apiRoot: process.env.TELEGRAM_API_ROOT });
    harness.telegram.failures.push({ method: 'sendMessage', code: 429, description: 'Too Many Requests', parameters: { retry_after: 1 } });
    assert.equal(await sendPrivate(telegram, 5, 'oi'), true);
    harness.telegram.failures.push({ method: 'sendMessage', code: 403, description: 'Forbidden: bot was blocked by the user' });
    assert.equal(await sendPrivate(telegram, 5, 'oi'), false);
    assert.equal(harness.takeCalls().length, 3);
  });

  it('lê os emojis premium e o nome de /registraemoji', () => {
    const { emojiIds, emojiName } = require('../dist/bots/guardaoi/emojis.js');
    const message = { text: '/registraemoji@TesteBot 🔥 fogo  azul', entities: [{ type: 'bot_command', offset: 0, length: 23 }, { type: 'custom_emoji', offset: 24, length: 2, custom_emoji_id: '77' }] };
    assert.deepEqual(emojiIds(message), ['77']);
    assert.equal(emojiName(message), 'fogo azul');
    assert.deepEqual(emojiIds({ text: '/registraemoji 🔥' }), []);
  });

  it('converte a formatação do Telegram em HTML e botões de modelo', () => {
    const { toHtml, renderTemplate } = require('../dist/core/telegram/templates.js');
    assert.equal(toHtml({ text: 'a <b> c', entities: [{ type: 'bold', offset: 2, length: 3 }] }), 'a <b>&lt;b&gt;</b> c');
    assert.equal(toHtml({ text: 'a < c' }), 'a &lt; c');
    const premium = (offset) => ({ type: 'custom_emoji', offset, length: 2, custom_emoji_id: '77' });
    assert.equal(toHtml({ text: 'Oi 🔥', entities: [premium(3)] }), 'Oi <tg-emoji emoji-id="77">🔥</tg-emoji>');
    assert.equal(toHtml({ text: '<b>Oi</b> 🔥', entities: [premium(10)] }), '<b>Oi</b> <tg-emoji emoji-id="77">🔥</tg-emoji>', 'tags digitadas à mão continuam valendo');
    const { html, buttons } = renderTemplate('Oi {{user}}{{button:Regras|https://t.me/x}}', { user: 'Ana' });
    assert.equal(html, 'Oi Ana');
    assert.deepEqual(buttons, [[{ text: 'Regras', url: 'https://t.me/x' }]]);
  });
});

describe('modo noturno', () => {
  it('trata intervalos que viram o dia', () => {
    const { isNight } = require('../dist/bots/guardaoi/nightmode.js');
    assert.deepEqual(['22:59', '23:00', '03:00', '07:00'].map((time) => isNight('23:00', '07:00', time)), [false, true, true, false]);
    assert.deepEqual(['12:59', '13:00', '14:00'].map((time) => isNight('13:00', '14:00', time)), [false, true, false]);
  });
});

describe('fila e repetição de updates', () => {
  it('aceita cada update uma única vez', async () => {
    const { IdempotencyManager } = require('../dist/core/IdempotencyManager.js');
    assert.equal(await IdempotencyManager.isNewUpdate('bot', 9), true);
    assert.equal(await IdempotencyManager.isNewUpdate('bot', 9), false);
    assert.equal(await IdempotencyManager.isNewUpdate('outro', 9), true);
  });

  it('uma tarefa com erro não para a fila', async () => {
    const { scheduler } = require('../dist/core/ConcurrencyScheduler.js');
    const done = [];
    scheduler.schedule('x', async () => { throw new Error('falha de teste'); });
    await new Promise((resolve) => { scheduler.schedule('x', async () => { done.push(1); resolve(); }); });
    assert.deepEqual(done, [1]);
  });
});

describe('cópia de bot', () => {
  const TOKEN = '55:segredo-da-copia';
  const load = () => {
    const { config } = require('../dist/config/env.js');
    config.PUBLIC_WEBHOOK_URL = 'https://gateway.exemplo';
    const { botRepository } = require('../dist/core/repositories/BotRepository.js');
    const record = (id, source) => ({ id_bot: id, bot_token: source ? TOKEN : '1:original', category: 'Sorteios', fk_id_source_bot: source });
    botRepository.find = async (id) => id === 'sorteio' ? record(id, null) : record(id, 'sorteio');
    const { BotRegistry } = require('../dist/core/BotRegistry.js');
    return new BotRegistry();
  };

  it('só entra em operação com o webhook aceito e não mostra o token no erro', async () => {
    const registry = load();
    harness.telegram.failures.push({ method: 'setWebhook', code: 401, description: `Unauthorized ${TOKEN}` });
    await assert.rejects(registry.start('copia'), (error) => !error.message.includes(TOKEN));
    assert.equal(registry.get('copia'), undefined);
    await registry.start('copia');
    assert.equal(registry.get('copia').status, 'online');
    assert.equal(harness.takeCalls().at(-1).payload.url, 'https://gateway.exemplo/webhook/copia');
    await registry.stop();
  });

  it('deixa a rotina de assinaturas e o que não tem dono com o original', async () => {
    const registry = load();
    await registry.start('copia');
    await registry.start('sorteio');
    assert.equal(registry.owner('sorteio').id, 'sorteio');
    assert.equal(registry.owner('sorteio', 'copia').id, 'copia');
    assert.equal(registry.owner('guardaoi', 'copia'), undefined);
    await registry.stop();
    const { setupSorteio } = require('../dist/bots/sorteio/sorteio.entry.js');
    const { BotRuntime } = require('../dist/core/api/runtime.js');
    const { Telegraf } = require('telegraf');
    assert.deepEqual(setupSorteio(new Telegraf('1:x'), new BotRuntime('copia', true)), []);
  });
});

describe('FortCards', () => {
  it('confere a participação sem travar, e o que o bot não vê não conta como saída', async () => {
    const { checkChats } = require('../dist/bots/fortcards/membership.js');
    const status = { '@dentro': { status: 'member' }, '@dono': { status: 'creator' }, '@saiu': { status: 'left' }, '@restrito': { status: 'restricted', is_member: true }, '@restritofora': { status: 'restricted', is_member: false } };
    const telegram = { getChatMember: async (chat) => { if (!status[chat]) throw new Error('chat not found'); return status[chat]; } };
    assert.deepEqual(await checkChats(telegram, 1, [...Object.keys(status), '@inexistente']), { joined: ['@dentro', '@dono', '@restrito'], left: ['@saiu', '@restritofora'] });
    assert.deepEqual(await checkChats(telegram, 1, []), { joined: [], left: [] });
  });
});

describe('lista de bloqueios', () => {
  it('barra convites, subdomínios e tudo abaixo do endereço, sem atingir nomes parecidos', () => {
    const { findBlocked } = require('../dist/bots/guardaoi/filters.js');
    const entries = ['https://t.me/+', 'https://t.me/joinchat', 'wa.me', 'great-site.net', '@golpista_bot'].map((pattern) => ({ kind: 'url', pattern, groupId: null }));
    const blocked = (text) => Boolean(findBlocked({ text }, entries, 'g'));
    for (const text of ['entra https://t.me/+AbC123', 't.me/+x', 'https://t.me/joinchat/AAA', 'https://wa.me/5511', 'http://promo.great-site.net/x', 'fala com @golpista_bot', 'https://t.me/golpista_bot?start=1']) {
      assert.ok(blocked(text), text);
    }
    for (const text of ['https://t.me/fortnitebrasil', 'https://nowa.me/x', 'https://outragreat-site.net', '@golpista_botao', 'oi gente']) assert.ok(!blocked(text), text);
  });
});

describe('apresentação do bot de sorteio', () => {
  it('mostra cada plano por mês, trimestre, semestre e ano', () => {
    const table = require('../dist/bots/sorteio/onboarding.js').planTable([
      { id: 1, name: 'Simples', isDefault: true, monthlyPrice: 3, groupQuota: 0, channelQuota: 0, cycleDays: 30 },
      { id: 2, name: 'Sem preço', isDefault: false, monthlyPrice: null, groupQuota: 0, channelQuota: 0, cycleDays: 30 },
    ], 3);
    assert.match(table, /<b>Simples<\/b>\n {3}mensal: R\$\s?3,00 · trimestral: R\$\s?9,00 · semestral: R\$\s?18,00 · anual: R\$\s?36,00/);
    assert.doesNotMatch(table, /Sem preço/);
  });
  it('sem planos com preço, usa o valor mínimo do Clubinho', () => {
    assert.match(require('../dist/bots/sorteio/onboarding.js').planTable([], 5), /Clubinho<\/b>\n {3}mensal: R\$\s?5,00/);
  });
});

describe('grupos bloqueados', () => {
  const chat = { id: -100900, type: 'supergroup', title: 'Spam' };
  const user = { id: 9, is_bot: false, first_name: 'Ana' };
  const key = (botId) => `fnbr:runtime:v1:${botId}:blocked`;
  const methods = () => harness.takeCalls().map((call) => call.method);
  const create = (id, answered = []) => harness.createBot(id, (bot) => { bot.on('message', () => { answered.push(id); }); return []; });

  it('o bot sai sem responder, uma vez só, e continua atendendo os outros grupos', async () => {
    const answered = [];
    const { bot } = create('bloqueio', answered);
    harness.store.set(key('bloqueio'), JSON.stringify([chat.id]));
    await bot.handleUpdate(harness.message(chat, user, { text: 'oi' }));
    await bot.handleUpdate(harness.message(chat, user, { text: 'oi de novo' }));
    assert.deepEqual([methods(), answered], [['getChatMember', 'leaveChat'], []]);
    await bot.handleUpdate(harness.message({ ...chat, id: -100901 }, user, { text: 'oi' }));
    assert.deepEqual([methods(), answered], [[], ['bloqueio']]);
  });

  it('sai também quando alguém adiciona o bot, e sem a API ninguém é bloqueado', async () => {
    const answered = [];
    const { bot } = create('bloqueio2', answered);
    harness.store.set(key('bloqueio2'), JSON.stringify([chat.id]));
    const member = (status) => ({ status, user: { id: 1, is_bot: true, first_name: 'Bot' } });
    await bot.handleUpdate({ update_id: 990001, my_chat_member: { chat, from: user, date: 1, old_chat_member: member('left'), new_chat_member: member('member') } });
    assert.deepEqual(methods(), ['getChatMember', 'leaveChat']);
    harness.store.clear();
    await bot.handleUpdate(harness.message(chat, user, { text: 'oi' }));
    assert.deepEqual([methods(), answered], [[], ['bloqueio2']]);
  });

  it('tira todos os bots e separa quem saiu, quem não estava e quem falhou', async () => {
    const { runningBots } = require('../dist/core/running.js');
    const { leaveEverywhere } = require('../dist/core/telegram/blockedChats.js');
    create('b1');
    const run = () => leaveEverywhere([runningBots.get('b1')], chat.id);
    assert.deepEqual(await run(), [{ botId: 'b1', status: 'left', error: null }]);
    harness.telegram.failures.push({ method: 'getChatMember', code: 400, description: 'Bad Request: chat not found' });
    assert.equal((await run())[0].status, 'absent');
    harness.telegram.failures.push({ method: 'leaveChat', code: 400, description: 'Bad Request: algo' });
    assert.deepEqual(await run(), [{ botId: 'b1', status: 'failed', error: 'Bad Request: algo' }]);
  });
});

describe('Loja Fortnite: imagem, arquivo e avisos', () => {
  const channel = -1009; const group = -1008; const other = -1007;
  const post = (fields) => ({ kind: 'shop', shopDate: '2026-12-29', revision: 1, caption: '<b>Loja</b>', fileMode: 'off', fileName: 'loja-fortnite-29-12-2026',
    imagesBase64: [Buffer.from('um').toString('base64'), Buffer.from('dois').toString('base64')], targets: [{ key: 'channel', chatId: channel }], ...fields });
  const deliver = (fields, onPosted, waitMs = 60) => require('../dist/bots/lojafortnite/lojafortnite.delivery.js').deliverShopPost(new (require('telegraf').Telegraf)('1:token', { telegram: { apiRoot: process.env.TELEGRAM_API_ROOT } }).telegram, post(fields), onPosted, waitMs);
  const forward = async (messageId) => {
    const { rememberForwards } = require('../dist/bots/lojafortnite/discussion.js');
    await rememberForwards({ chat: { id: group }, message: { message_id: 77, is_automatic_forward: true, forward_origin: { type: 'channel', chat: { id: channel }, message_id: messageId } } }, async () => undefined);
  };
  // Num envio com arquivos, tudo chega como texto.
  const parsed = (value) => typeof value === 'string' ? JSON.parse(value) : value;
  const sent = () => harness.takeCalls().filter(({ method }) => method !== 'getChat').map(({ method, payload }) => ({ method, chat: Number(payload.chat_id), media: parsed(payload.media), reply: parsed(payload.reply_parameters) }));
  before(() => harness.telegram.chats.set(channel, { id: channel, type: 'channel', title: 'Canal', linked_chat_id: group }));

  it('comenta os arquivos na postagem do canal, no grupo de discussão', async () => {
    const results = await deliver({ fileMode: 'comment' }, async ([{ messageId }]) => { setTimeout(() => void forward(messageId), 15); }, 2000);
    assert.equal(results[0].fileStatus, 'comment');
    const [photos, files] = sent();
    assert.deepEqual([photos.method, photos.chat, photos.media.map(({ type }) => type), photos.media[0].caption, photos.media[1].caption], ['sendMediaGroup', channel, ['photo', 'photo'], '<b>Loja</b>', undefined]);
    assert.deepEqual([files.chat, files.media.map(({ type }) => type), files.reply.message_id], [group, ['document', 'document'], 77]);
  });

  it('sem acesso ao grupo de discussão, os arquivos vão para o canal, e no grupo respondem à postagem', async () => {
    const results = await deliver({ fileMode: 'comment', targets: [{ key: 'channel', chatId: channel }, { key: 'group', chatId: other, threadId: 5 }] });
    assert.deepEqual(results.map(({ fileStatus }) => fileStatus), ['fallback', 'message']);
    const calls = sent();
    assert.deepEqual(calls.map(({ chat }) => chat), [channel, other, channel, other]);
    // O segundo destino reaproveita o que o Telegram já guardou.
    assert.deepEqual([calls[1].media[0].media, calls[3].media[0].media], ['foto-0', 'arquivo-0']);
    assert.deepEqual(calls.slice(2).map(({ reply }) => reply.message_id), results.map(({ messageId }) => messageId));
  });

  it('uma falha não impede os outros destinos, e a do arquivo não desfaz a postagem', async () => {
    harness.telegram.failures.push({ method: 'sendPhoto', code: 403, description: 'Forbidden: bot was kicked' }, { method: 'sendDocument', code: 400, description: 'Bad Request: algo' });
    const results = await deliver({ imagesBase64: [Buffer.from('um').toString('base64')], fileMode: 'message', targets: [{ key: 'a', chatId: other }, { key: 'b', chatId: other }] });
    assert.deepEqual(results.map(({ ok, permanent, fileStatus }) => [ok, permanent, fileStatus]), [[false, true, undefined], [true, undefined, 'failed']]);
    assert.deepEqual(sent().map(({ method }) => method), ['sendPhoto', 'sendPhoto', 'sendDocument']);
  });

  it('escreve o aviso com preço, pacote e prazo, sem deixar passar HTML', () => {
    const { alertText } = require('../dist/bots/lojafortnite/lojafortnite.entry.js');
    const text = alertText({ items: [{ name: 'Tom & <Jerry>', price: '1.500', bundle: null, until: '2026-12-30T23:59:59.999Z' }, { name: 'Rubi', price: '2.000', bundle: 'Pacotão', until: null }] });
    assert.match(text, /Tom &amp; &lt;Jerry&gt;<\/b> — 1\.500 V-Bucks · até 30\/12/);
    assert.match(text, /Rubi<\/b> — 2\.000 V-Bucks <i>\(no pacote Pacotão\)/);
  });
});

describe('Lojas: o que já saiu não sai de novo', () => {
  const telegram = () => new (require('telegraf').Telegraf)('1:token', { telegram: { apiRoot: process.env.TELEGRAM_API_ROOT } }).telegram;
  const image = Buffer.from('um').toString('base64');
  /** API de mentira que oferece sempre a mesma postagem e recusa as confirmações enquanto `refuses`. */
  const withApi = async (offer, run) => {
    const api = { refuses: true, reports: [] };
    const real = globalThis.fetch;
    globalThis.fetch = async (url, { body }) => {
      if (/check$/.test(url)) return Response.json(offer);
      api.reports.push(JSON.parse(body));
      return api.refuses ? Response.json({ message: 'Dado inválido' }, { status: 400 }) : Response.json({ ok: true });
    };
    try { await run(api); } finally { globalThis.fetch = real; }
  };
  const sends = () => harness.takeCalls().filter(({ method }) => method.startsWith('send')).length;

  it('Rocket League: uma confirmação recusada é repetida, e a postagem não', async () => {
    const { runRotationCheck } = require('../dist/bots/lojarl/lojarl.entry.js');
    harness.takeCalls();
    await withApi({ changed: true, fingerprint: 'rot-1', shopDate: '2026-12-29', caption: 'Loja', imagesBase64: [image], targets: [{ key: 'channel:-5:0', chatId: -5 }], alerts: [], attributionUrl: 'https://itemshop.gg' }, async (api) => {
      await assert.rejects(runRotationCheck(telegram(), 'lojarl'));
      assert.equal(sends(), 1);
      await assert.rejects(runRotationCheck(telegram(), 'lojarl'));
      api.refuses = false;
      await runRotationCheck(telegram(), 'lojarl');
      assert.equal(sends(), 0);
      assert.deepEqual(api.reports.at(-1).targets, ['channel:-5:0']);
    });
  });

  it('Fortnite: vale para a loja e para a previsão, e a confirmação não leva campos vazios', async () => {
    const { runShopCheck } = require('../dist/bots/lojafortnite/lojafortnite.entry.js');
    harness.takeCalls();
    for (const kind of ['shop', 'prediction', 'result']) {
      const post = { kind, shopDate: '2026-12-29', revision: 1, caption: 'Loja', fileMode: 'off', fileName: 'loja', imagesBase64: [image], targets: [{ key: 'channel:-6:0', chatId: -6 }] };
      await withApi({ post, alerts: [] }, async (api) => {
        await assert.rejects(runShopCheck(telegram(), 'lojafortnite'));
        assert.equal(sends(), 1, kind);
        await assert.rejects(runShopCheck(telegram(), 'lojafortnite'));
        api.refuses = false;
        await runShopCheck(telegram(), 'lojafortnite');
        assert.equal(sends(), 0, kind);
        const [target] = api.reports.at(-1).post.targets;
        assert.deepEqual([Object.keys(target), typeof target.messageId], [['key', 'messageId'], 'number']);
      });
    }
  });
});

it('the tokens changed in the database reach the .env, and nothing else in it changes', async (t) => {
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
  const { syncEnvTokens } = require('../dist/core/telegram/envTokens');
  const folder = mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'fnbr-env-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = `${folder}/.env`;
  const before = '# FAKE_BOT_TOKEN=111:old\r\nTELEGRAM_BOT_TOKEN="111:old" # login\r\nLOGGER_BOT_TOKEN=222:old\nAWARDS_BOT_TOKEN=\nELEMENTARIO_BOT_TOKEN=333:old\nOTHER_BOT_TOKEN=444:same\nDB_PASSWORD=111:old\n';
  writeFileSync(file, before);
  const tokens = ['111:new$&-_', '222:revoked', '444:same'];
  const result = await syncEnvTokens(file, tokens, async (token) => token !== '222:revoked');
  assert.deepEqual(result, { updated: ['TELEGRAM_BOT_TOKEN'], unknown: ['ELEMENTARIO_BOT_TOKEN'], rejected: ['LOGGER_BOT_TOKEN'] });
  assert.equal(readFileSync(file, 'utf8'), before.replace('"111:old"', () => '"111:new$&-_"'));
});

describe('bot em manutenção ou desligado', () => {
  const http = require('node:http');
  const user = { id: 77, is_bot: false, first_name: 'Ana' };
  const home = { id: 77, type: 'private', first_name: 'Ana' };
  const group = { id: -1007, type: 'supergroup', title: 'Grupo' };
  let api; let bot; let status; let answer; let reason; let passed;

  before(async () => {
    const { config } = require('../dist/config/env.js');
    api = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; }).on('end', () => {
        const { command } = JSON.parse(body || '{}');
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ userStatus: 'active', isEnabled: !answer, unavailableMessage: answer, command: command ? { trigger: `/${command}`, reason } : null }));
      });
    }).listen(0, '127.0.0.1');
    await new Promise((resolve) => api.once('listening', resolve));
    config.FNBR_API_BASE_URL = `http://127.0.0.1:${api.address().port}/api/v1`;
    const { registerUnavailable } = require('../dist/core/telegram/unavailable.js');
    ({ bot } = harness.createBot('parado', (telegraf, runtime) => {
      registerUnavailable(telegraf, runtime, () => status);
      telegraf.use(() => { passed += 1; });
      return [];
    }));
  });
  after(() => { require('../dist/config/env.js').config.FNBR_API_BASE_URL = 'http://127.0.0.1:9/api/v1'; api.closeAllConnections(); return new Promise((resolve) => api.close(resolve)); });
  beforeEach(() => { [status, answer, reason, passed] = ['offline', '<b>Volto</b> &amp; já', 'ok', 0]; harness.store.set('fnbr:runtime:v1:parado:blocked', '[]'); });
  const handle = async (update) => { await bot.handleUpdate(update); return harness.takeCalls().filter(({ method }) => method !== 'getMe'); };

  it('desligado, responde a mensagem configurada no privado, uma vez a cada 20 segundos', async () => {
    const calls = await handle(harness.message(home, user, { text: '/start' }));
    assert.deepEqual([calls.length, calls[0].method, calls[0].payload.text], [1, 'sendMessage', '<b>Volto</b> &amp; já']);
    assert.deepEqual(await handle(harness.message(home, user, { text: 'oi' })), []);
    assert.equal(passed, 0);
  });

  it('num grupo, responde só ao próprio comando e só para quem pediu', async () => {
    assert.deepEqual(await handle(harness.message(group, user, { text: 'bom dia' })), []);
    reason = 'not_addressed';
    assert.deepEqual(await handle(harness.message(group, user, { text: '/ajuda' })), []);
    reason = 'ok';
    const [call] = await handle(harness.message(group, user, { text: '/card' }));
    assert.equal(call.payload.ephemeral_message_parameters.receiver_user_id, 77);
  });

  it('num botão, responde no aviso do Telegram, sem as tags', async () => {
    const [call] = await handle(harness.click(home, user, 'x'));
    assert.deepEqual([call.method, call.payload.text], ['answerCallbackQuery', 'Volto & já']);
  });

  it('em manutenção, quem administra continua usando e a moderação segue', async () => {
    status = 'maintenance';
    await handle(harness.message(group, user, { text: 'bom dia' }));
    assert.equal(passed, 1);
    answer = null;
    assert.deepEqual(await handle(harness.message(home, user, { text: '/start' })), []);
    assert.equal(passed, 2);
  });

  it('desligado, as rotinas param e voltam quando ele é ligado', async () => {
    const { every, onlyWhile } = require('../dist/core/jobs/schedule.js');
    let runs = 0; let on = false;
    const schedule = onlyWhile(() => on, () => every(0.02, 'teste', async () => { runs += 1; }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(runs, 0);
    on = true;
    await new Promise((resolve) => setTimeout(resolve, 80));
    await schedule.stop();
    assert.ok(runs > 0);
  });
});

describe('métricas dos grupos', () => {
  const load = () => ({ ...require('../dist/bots/guardaoi/metrics.js'), ...require('../dist/core/api/client.js') });
  const at = (text) => new Date(text);
  const ana = { id: 7, firstName: 'Ana', lastName: 'Lima', username: 'ana' };

  it('soma por pessoa, grupo, dia e hora de Brasília, e conta à parte o que resiste a flood', async () => {
    const { GroupMetrics } = load();
    const sent = [];
    const metrics = new GroupMetrics({ reportMetrics: async (batch) => { sent.push(batch); } });
    metrics.message(-1, ana, at('2026-12-02T02:59:50Z')); // 23:59:50 do dia 1
    metrics.message(-1, ana, at('2026-12-02T02:59:55Z'));
    metrics.message(-1, ana, at('2026-12-02T03:00:25Z')); // já é dia 2
    metrics.joined(-1, at('2026-12-02T03:00:30Z'));
    metrics.left(-1, at('2026-12-02T03:00:40Z'));
    await metrics.flush();
    await metrics.flush();
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].groups, [
      { chatId: -1, day: '2026-12-01', hour: 23, messages: 2, joins: 0, leaves: 0 }, { chatId: -1, day: '2026-12-02', hour: 0, messages: 1, joins: 1, leaves: 1 }]);
    assert.deepEqual(sent[0].members.map(({ day, messages, spacedMessages, name }) => [day, messages, spacedMessages, name]), [['2026-12-01', 2, 1, 'Ana Lima'], ['2026-12-02', 1, 1, 'Ana Lima']]);
  });

  it('repete com o mesmo id o lote que falhou e desiste do que a API recusou', async () => {
    const { GroupMetrics, ApiError } = load();
    const ids = [];
    let error = new ApiError('fora do ar', 502, 'x');
    const metrics = new GroupMetrics({ reportMetrics: async (batch) => { ids.push(batch.batchId); if (error) throw error; } });
    metrics.message(-1, ana, at('2026-12-02T03:00:00Z'));
    await assert.rejects(metrics.flush());
    error = null;
    await metrics.flush();
    assert.equal(ids.length, 2);
    assert.equal(ids[0], ids[1]);
    error = new ApiError('recusado', 400, 'x');
    metrics.message(-1, ana, at('2026-12-02T03:01:00Z'));
    await metrics.flush();
    error = null;
    await metrics.flush();
    assert.equal(ids.length, 3);
  });
});

describe('auditoria', () => {
  it('leva para a API quem mandou a mensagem, e só enquanto ela é tratada', async () => {
    const { currentActor, registerActor } = require('../dist/core/actor.js');
    let middleware;
    registerActor({ use: (handler) => { middleware = handler; } });
    let seen;
    await middleware({ from: { id: 42 } }, async () => { await new Promise((resolve) => setImmediate(resolve)); seen = currentActor(); });
    assert.equal(seen, 42);
    assert.equal(currentActor(), undefined);
  });
});

describe('upgrade do Clubinho', () => {
  const load = () => require('../dist/bots/sorteio/club.upgrade.js');
  const upgrade = (count) => ({ planId: 7, planName: 'Elite', periods: Array.from({ length: count }, (_, index) => ({ months: index + 1, price: 5 * (index + 1) })) });

  it('oferece os meses dois a dois e nunca esconde o total', () => {
    const rows = load().monthsKeyboard(upgrade(3)).inline_keyboard;
    assert.deepEqual(rows.map((row) => row.map((item) => item.callback_data)), [['up_months_7_1', 'up_months_7_2'], ['up_months_7_3'], ['up_list']]);
    const many = load().monthsKeyboard(upgrade(24)).inline_keyboard.flat();
    assert.equal(many.length, 13);
    assert.equal(many.at(-2).callback_data, 'up_months_7_24');
  });

  it('só mostra a ordem dos planos quando há mais de um', () => {
    const { scheduleText } = load();
    assert.equal(scheduleText([{ planName: 'Elite', until: '2027-02-28' }]), '');
    assert.match(scheduleText([{ planName: 'Elite', until: '2027-02-28' }, { planName: 'A & B', until: '2027-05-31' }]), /Elite até 28\/02\/2027, depois A &amp; B até 31\/05\/2027/);
  });
});

describe('tópicos', () => {
  it('reconhece o nome atual e o original de um tópico', () => {
    const { topicIn } = require('../dist/core/telegram/topics.js');
    const inside = { reply_to_message: { forum_topic_created: { name: 'Logs' } } };
    assert.deepEqual(topicIn({ forum_topic_created: { name: 'Logs' } }), { name: 'Logs', isClosed: false });
    assert.deepEqual(topicIn({ ...inside, text: 'Oi' }), { name: 'Logs', isOriginal: true });
    assert.deepEqual(topicIn({ ...inside, forum_topic_closed: {} }), { name: 'Logs', isClosed: true, isOriginal: true });
    assert.deepEqual(topicIn({ ...inside, forum_topic_edited: { name: 'Registros' } }), { name: 'Registros' });
    assert.equal(topicIn({ text: 'Oi', reply_to_message: { text: 'Olá' } }), null);
  });
});

describe('benefícios do Clubinho', () => {
  it('mostra a lista da API, com os nomes do painel, sem aceitar HTML', () => {
    const { benefitLines } = require('../dist/core/telegram/clubNotice.js');
    assert.deepEqual(benefitLines({ perks: [{ icon: '🔨', name: 'Votar em <b>banimentos</b>' }] }), ['🔨 Votar em &lt;b&gt;banimentos&lt;/b&gt;']);
    assert.deepEqual(benefitLines({}), []);
  });
});

describe('botão fora do prazo', () => {
  const press = async (description) => {
    const { Telegraf, TelegramError } = require('telegraf');
    const { toleratesLateAnswers } = require('../dist/core/telegram/commands.js');
    const bot = new Telegraf('1:a');
    bot.botInfo = { id: 1, is_bot: true, first_name: 'Bot', username: 'bot' };
    // Cada atualização tem o seu próprio cliente do Telegram.
    bot.use((ctx, next) => { ctx.telegram.callApi = async () => { throw new TelegramError({ error_code: 400, description }); }; return next(); });
    const failures = [];
    bot.catch((error) => failures.push(error.description));
    let hasContinued = false;
    toleratesLateAnswers(bot);
    bot.action('x', async (ctx) => { await ctx.answerCbQuery('Pronto'); hasContinued = true; });
    await bot.handleUpdate({ update_id: 1, callback_query: { id: '1', from: { id: 2, is_bot: false, first_name: 'Ana' }, chat_instance: '1', data: 'x' } });
    return { failures, hasContinued };
  };

  it('não vira erro nem interrompe a ação', async () => {
    assert.deepEqual(await press('Bad Request: query is too old and response timeout expired or query ID is invalid'), { failures: [], hasContinued: true });
  });

  it('mantém os outros erros', async () => {
    assert.deepEqual(await press('Bad Request: outro'), { failures: ['Bad Request: outro'], hasContinued: false });
  });
});

describe('jogos no Telegram', () => {
  // Carregado só na hora: a configuração do gateway é lida na primeira vez, e outros testes a preparam antes.
  const load = () => require('../dist/bots/fortme/games.js');
  const { TelegramError } = require('telegraf');

  /** Entrega um update com a API de mentira e devolve o que saiu para o Telegram e para a API. */
  async function deliver(update, answer) {
    const { Telegraf } = require('telegraf');
    const bot = new Telegraf('1:a');
    bot.botInfo = { id: 1, is_bot: true, first_name: 'Bot', username: 'bot' };
    const [sent, asked] = [[], []];
    bot.use((ctx, next) => { ctx.telegram.callApi = async (method, payload) => { sent.push({ method, payload }); return true; }; return next(); });
    load().registerGames(bot, { botId: 'fortme' });
    let isOther = false;
    bot.on('callback_query', () => { isOther = true; });
    const original = global.fetch;
    global.fetch = async (url, options) => { asked.push({ url, body: options.body && JSON.parse(options.body) }); return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } }); };
    try { await bot.handleUpdate({ update_id: 1, ...update }); } finally { global.fetch = original; }
    return { sent, asked, isOther };
  }
  const from = { id: 2, is_bot: false, first_name: 'Ana' };
  const chat = { id: -100, type: 'supergroup', title: 'Grupo' };
  const query = (fields) => ({ callback_query: { id: '9', from, chat_instance: '77', ...fields } });

  it('abre a partida no endereço da API, sabendo de qual mensagem ela veio', async () => {
    const { sent, asked } = await deliver(query({ game_short_name: 'infinito', message: { message_id: 5, date: 1, chat } }), { url: 'https://jogo/#acesso=x', message: null });
    assert.deepEqual([asked[0].body.chatId, asked[0].body.messageId, asked[0].body.chatInstance, asked[0].body.chat.id], [-100, 5, '77', -100]);
    assert.deepEqual([sent[0].method, sent[0].payload.url], ['answerCallbackQuery', 'https://jogo/#acesso=x']);
  });

  it('mensagem do modo inline não diz o grupo, e a recusa vira alerta', async () => {
    const { sent, asked } = await deliver(query({ game_short_name: 'infinito', inline_message_id: 'abc' }), { url: null, message: 'Em teste.' });
    assert.deepEqual([asked[0].body.inlineMessageId, asked[0].body.chatId], ['abc', undefined]);
    assert.deepEqual([sent[0].payload.text, sent[0].payload.show_alert, sent[0].payload.url], ['Em teste.', true, undefined]);
  });

  it('os outros botões seguem para o bot', async () => {
    const { asked, isOther } = await deliver(query({ data: 'gm_r_infinito', message: { message_id: 5, date: 1, chat } }), {});
    assert.deepEqual([asked.length, isOther], [0, true]);
  });

  it('no modo inline oferece os jogos, e o primeiro botão abre a partida', async () => {
    const { sent } = await deliver({ inline_query: { id: '3', from, query: 'corrída', offset: '' } }, [{ code: 'infinito', title: 'Corrida Infinita', shortName: 'infinito' }, { code: 'b', title: 'Outro', shortName: 'outro' }]);
    assert.deepEqual(sent[0].payload.results.map(({ type, id }) => [type, id]), [['game', 'infinito']]);
    assert.deepEqual(sent[0].payload.results[0].reply_markup.inline_keyboard[0][0].callback_game, {});
  });

  it('separa o placar que não mudou da recusa e do que vale repetir', async () => {
    const answer = (code, description) => load().setGameScore({ callApi: async () => { throw new TelegramError({ error_code: code, description }); } }, { userId: 2, score: 10, chatId: -100, messageId: 5 });
    assert.deepEqual(await answer(400, 'Bad Request: BOT_SCORE_NOT_MODIFIED'), { status: 'unchanged' });
    assert.equal((await answer(400, 'Bad Request: message not found')).status, 'refused');
    await assert.rejects(answer(502, 'Bad Gateway'));
    const calls = [];
    await load().setGameScore({ callApi: async (method, payload) => { calls.push(payload); } }, { userId: 2, score: 10, force: true, inlineMessageId: 'abc' });
    assert.deepEqual(calls[0], { user_id: 2, score: 10, force: true, inline_message_id: 'abc' });
  });

  it('tira o botão de compartilhar de um bot sem modo inline', () => {
    const markup = { inline_keyboard: [[{ callback_game: {} }], [{ callback_data: 'a' }, { switch_inline_query: 'x' }]] };
    assert.deepEqual(load().withoutInline({ botInfo: {} }, markup).inline_keyboard, [[{ callback_game: {} }], [{ callback_data: 'a' }]]);
    assert.equal(load().withoutInline({ botInfo: { supports_inline_queries: true } }, markup), markup);
  });
});

describe('logs e perfil', () => {
  const { Telegram } = require('telegraf');
  // Carregados só dentro dos testes: antes do "before", a configuração sairia do .env.
  const staffName = (...args) => require('../dist/core/telegram/html.js').staffName(...args);
  const userTag = (...args) => require('../dist/core/telegram/html.js').userTag(...args);
  const checkProfile = (...args) => require('../dist/bots/guardaoi/filters.js').checkProfile(...args);
  const findInProfile = (...args) => require('../dist/bots/guardaoi/filters.js').findInProfile(...args);
  const check = (changes = {}) => ({ status: true, firstName: true, lastName: true, bio: true, words: ['vendo contas', 'crypto', 'c++'], action: 'ban', ...changes });
  const telegram = () => new Telegram('1:token', { apiRoot: process.env.TELEGRAM_API_ROOT });

  it('o ID vira hashtag com as letras do modo, e a equipe aparece sem link', () => {
    assert.deepEqual([userTag(1234), userTag(12345, 'Salve o mundo'), userTag(7, 'Lego'), userTag(7, 'Girls')], ['#BR1234', '#STW12345', '#LEGO7', '#BR7']);
    assert.equal(staffName({ id: 1, firstName: 'Ana', lastName: '<b>' }), 'Ana &lt;b&gt;');
    assert.ok(!staffName({ id: 1, firstName: '@ana_adm' }).includes('@ana_adm'));
  });

  it('acha a palavra inteira no nome, no sobrenome e na bio, só onde foi ligado', () => {
    assert.deepEqual(findInProfile({ firstName: 'VENDO  Côntas' }, check()), { word: 'vendo contas', where: 'no nome' });
    assert.deepEqual(findInProfile({ firstName: 'Ana', lastName: '𝗖𝗿𝘆𝗽𝘁𝗼' }, check()), { word: 'crypto', where: 'no sobrenome' });
    assert.deepEqual(findInProfile({ bio: 'dev c++, sp' }, check()), { word: 'c++', where: 'na bio' });
    assert.equal(findInProfile({ firstName: 'Cryptonita' }, check()), null);
    assert.equal(findInProfile({ lastName: 'crypto' }, check({ lastName: false })), null);
    assert.equal(findInProfile({ firstName: 'crypto' }, check({ status: false })), null);
    assert.equal(findInProfile({ firstName: 'crypto' }, undefined), null);
  });

  const group = (profileCheck) => ({ id: 'g', chatId: -1005, name: 'Grupo', isVip: false, config: { profileCheck }, state: {} });
  function runtime(role = null) {
    const punished = [];
    return { punished, botId: 'guardaoi', role: async () => role, channel: async () => ({ chatId: -900, threadId: null }), recordEvent: async () => undefined, updateAction: async () => undefined,
      community: async () => ({ mode: 'Salve o mundo' }), userTag: (id) => userTag(id, 'Salve o mundo'),
      punish: async (request) => { punished.push(request); return { action: { id: '1', type: request.type, reason: request.reason, groupName: 'Grupo', createdAt: new Date().toISOString(), expiresAt: null }, escalation: null, chatIds: [-1005], clubSuspended: false }; } };
  }

  it('lê a bio uma vez, apaga a mensagem e bane uma vez só', async () => {
    harness.telegram.chats.set(70, { id: 70, type: 'private', first_name: 'Ana', bio: 'Crypto fácil' });
    const own = runtime();
    const user = { id: 70, firstName: 'Ana' };
    for (const id of [1, 2]) assert.equal(await checkProfile(telegram(), own, group(check()), user, { message_id: id, text: 'oi' }), 'ban');
    const calls = harness.takeCalls();
    const count = (method) => calls.filter((call) => call.method === method).length;
    assert.deepEqual([count('getChat'), count('deleteMessage'), count('banChatMember'), own.punished.length], [1, 2, 1, 1]);
    assert.equal(own.punished[0].reason, 'Perfil: "crypto" na bio');
    assert.match(calls.find((call) => call.method === 'sendMessage').payload.text, /ID:<\/b> #STW70/);
  });

  it('só avisar não pune, uma bio que falha não pune, e a equipe entra em paz', async () => {
    const own = runtime();
    for (const id of [1, 2]) assert.equal(await checkProfile(telegram(), own, group(check({ action: 'notify' })), { id: 71, firstName: 'crypto' }, { message_id: id }), null);
    assert.deepEqual([harness.takeCalls().map(({ method }) => method), own.punished.length], [['sendMessage'], 0]);
    harness.telegram.failures.push({ method: 'getChat', code: 400, description: 'Bad Request: chat not found' });
    assert.equal(await checkProfile(telegram(), own, group(check()), { id: 72, firstName: 'Bia' }), null);
    assert.equal(await checkProfile(telegram(), runtime('admin'), group(check()), { id: 73, firstName: 'crypto' }), null);
  });
});
