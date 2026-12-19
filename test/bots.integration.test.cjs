// Os três bots contra uma fnbr-api real e um Telegram de mentira. Só roda com:
//   FNBR_API_TEST_URL=http://127.0.0.1:3910/api/v1 e DB_* do MESMO banco local usado por essa API.
const assert = require('node:assert/strict');
const { describe, it, before, after, beforeEach } = require('node:test');
const harness = require('./harness.cjs');

const url = process.env.FNBR_API_TEST_URL;
const isLocal = ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST) && /_test$/.test(process.env.DB_NAME ?? '');
const skip = !url || !isLocal ? 'Defina FNBR_API_TEST_URL e um banco local terminado em _test.' : false;

const run = Date.now() % 1e8;
const person = (offset, first_name) => ({ id: run * 10 + offset, is_bot: false, first_name });
const owner = person(1, 'Dona');
const ana = person(2, 'Ana <3');
const bia = person(3, 'Bia');
const chatOf = (user) => ({ id: user.id, type: 'private', first_name: user.first_name });
const group = { id: -1000000000000 - run * 10, type: 'supergroup', title: `Grupo ${run}` };
const vip = { id: group.id - 1, type: 'supergroup', title: `Clubinho ${run}` };
const staff = { id: group.id - 2, type: 'supergroup', title: `Equipe ${run}`, is_forum: true };

const GENERIC_ERROR = /Não foi possível concluir|demorando para responder/;
const textOf = ({ payload }) => payload.text ?? payload.caption ?? '';

describe('bots com a API', { skip }, () => {
  let pool;
  const bots = {};

  /** Entrega o update e devolve o que saiu para o Telegram. Erro genérico é sempre falha do teste. */
  async function deliver(bot, update) {
    harness.takeCalls();
    await bot.bot.handleUpdate(update);
    const calls = harness.takeCalls();
    for (const call of calls) assert.doesNotMatch(textOf(call), GENERIC_ERROR, JSON.stringify(update));
    return calls;
  }
  const say = (bot, chat, from, text, fields = {}) => deliver(bot, harness.message(chat, from, { text, ...fields }));
  const tap = (bot, chat, from, data, fields) => deliver(bot, harness.click(chat, from, data, fields));
  const texts = (calls) => calls.map(textOf).join('\n');
  const reply = (from, fields = {}) => ({ reply_to_message: { message_id: harness.nextMessageId(), date: 1, chat: group, from, text: 'oi', ...fields } });

  before(async () => {
    await harness.start({ FNBR_API_BASE_URL: url });
    pool = require('../dist/core/database.js').dbPool;
    bots.sorteio = harness.createBot('sorteio', require('../dist/bots/sorteio/sorteio.entry.js').setupSorteio);
    bots.guardaoi = harness.createBot('guardaoi', require('../dist/bots/guardaoi/guardaoi.entry.js').setupGuardaoi);
    bots.fortme = harness.createBot('fortme', require('../dist/bots/fortme/index.js').setupFortme);
    // Grupos e canais de execuções anteriores não podem entrar nas ações em massa.
    await pool.query(`UPDATE community.tb_comunidade SET status = 'inactive'`);
    await pool.query('DELETE FROM bot_engine.tb_bot_channel');
    for (const [id, { runtime }] of Object.entries(bots)) {
      const { userId } = await runtime.context({ id: owner.id, firstName: owner.first_name });
      await pool.query(`INSERT INTO bot_engine.tb_bot_admin (fk_id_bot, fk_id_user, role) VALUES ($1, $2, 'owner')`, [id, userId]);
    }
    const toChat = ({ id, type, title }) => ({ id, type, title });
    for (const chat of [group, vip]) await bots.sorteio.runtime.context({ id: owner.id, firstName: 'Dona' }, toChat(chat));
    await pool.query('UPDATE community.tb_comunidade SET is_vip = TRUE WHERE platform_id = $1', [vip.id]);
  });
  after(async () => {
    await pool?.end();
    await harness.stop();
  });

  it('responde com o texto do painel nos três bots e conta um uso', async () => {
    for (const id of ['sorteio', 'guardaoi', 'fortme']) {
      const trigger = `/painel${run}`;
      const { rows: [command] } = await pool.query(
        `INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, description, is_custom, response_config)
         SELECT id_module, $2, 'Teste', TRUE, $3 FROM bot_engine.tb_module WHERE fk_id_bot = $1 AND code = 'geral' RETURNING id_command`,
        [id, trigger, JSON.stringify({ text: '<b>Oi</b> {{user}}{{button:Site|https://example.com}}' })]);
      const [answer] = await say(bots[id], chatOf(ana), ana, trigger);
      assert.match(textOf(answer), /<b>Oi<\/b> .*Ana &lt;3/);
      assert.equal(answer.payload.reply_markup.inline_keyboard[0][0].url, 'https://example.com');
      const { rows } = await pool.query('SELECT executions FROM bot_engine.tb_command_usage WHERE fk_id_command = $1', [command.id_command]);
      assert.deepEqual(rows.map((row) => row.executions), [1], id);
    }
  });

  describe('sorteio', () => {
    let giveaway;

    it('cria pelo runtime/painel e apura via botões', async () => {
      giveaway = await bots.sorteio.runtime.createGiveaway({
        chatId: group.id, requestedBy: owner.id, winnersCount: 2, title: 'Skin & Emote', value: 'R$ 38,50', description: 'Boa sorte',
      });
      assert.equal(giveaway.title, 'Skin & Emote');
      const [answer] = await tap(bots.sorteio, group, ana, `sortear_${giveaway.id}`);
      assert.match(answer.payload.text, /não tem permissão/);
    });

    it('registra cada pessoa uma vez e junta os cliques em uma edição do contador', async () => {
      assert.match((await tap(bots.sorteio, group, ana, `participar_${giveaway.id}`))[0].payload.text, /está participando/);
      assert.match((await tap(bots.sorteio, group, ana, `participar_${giveaway.id}`))[0].payload.text, /já está participando/);
      await tap(bots.sorteio, group, bia, `participar_${giveaway.id}`);
      await new Promise((resolve) => { setTimeout(resolve, 3600); });
      const edits = harness.takeCalls().filter((call) => call.method === 'editMessageCaption' || call.method === 'editMessageText');
      assert.ok(edits.length <= 1);
    });

    it('apura, publica o resultado sem botões e avisa os ganhadores', async () => {
      const calls = await tap(bots.sorteio, group, owner, `sortear_${giveaway.id}`);
      assert.deepEqual(calls.filter((call) => call.method === 'sendMessage' && Number(call.payload.chat_id) > 0).map((call) => call.payload.chat_id).sort(), [ana.id, bia.id]);
      const [again] = await tap(bots.sorteio, group, owner, `sortear_${giveaway.id}`);
      assert.match(again.payload.text, /já foi encerrado/);
    });

    it('libera os recursos do Clubinho só para assinantes', async () => {
      await bots.sorteio.runtime.registerPayment({ user: { id: ana.id, firstName: ana.first_name }, requestedBy: owner.id, months: 3, amount: 9, receiptFileId: `c${run}`, receiptUniqueId: `c${run}` });
      assert.match(texts(await say(bots.sorteio, chatOf(ana), ana, '/assinatura')), /Dias restantes:<\/b> 90/);
      assert.match(texts(await say(bots.sorteio, chatOf(bia), bia, '/assinatura')), /não possui assinatura/);
      // A parte da comunidade e o total só existem na resposta para a equipe.
      const memberCash = texts(await say(bots.sorteio, chatOf(ana), ana, '/caixa'));
      assert.match(memberCash, /Caixa de Sorteio/);
      assert.doesNotMatch(memberCash, /Comunidade|Total/);
      assert.match(texts(await say(bots.sorteio, chatOf(owner), owner, '/caixa')), /Caixa da Comunidade[\s\S]*Total arrecadado/);
      assert.match(texts(await say(bots.sorteio, chatOf(ana), ana, '/caixa mes')), /Apenas administradores/);
      assert.match(texts(await say(bots.sorteio, chatOf(bia), bia, '/caixa')), /Clubinho/);
      assert.match(texts(await say(bots.sorteio, chatOf(ana), ana, '/settag Pro Player')), /Tag definida/);
      assert.match(texts(await say(bots.sorteio, chatOf(ana), ana, '/settag um título comprido demais')), /muito longa/);
    });

    it('avisa do vencimento e retira o acesso de quem venceu, uma única vez', async () => {
      const { runDailySubscriptions } = require('../dist/bots/sorteio/sorteio.entry.js');
      const setEnd = (days) => pool.query(
        `UPDATE economy.tb_subscription SET end_date = (NOW() AT TIME ZONE 'America/Sao_Paulo')::date + $2::int, start_date = start_date - 100
         WHERE fk_id_user = (SELECT fk_id_user FROM iam.tb_user_identity WHERE provider = 'telegram' AND provider_user_id = $1)`, [String(ana.id), days]);
      const daily = async () => { harness.takeCalls(); await runDailySubscriptions(bots.sorteio.bot, bots.sorteio.runtime); return harness.takeCalls(); };
      const toAna = (calls) => calls.filter((call) => call.payload.chat_id === ana.id).map(textOf).join();
      await setEnd(2);
      assert.match(toAna(await daily()), /quase no fim/);
      assert.equal(toAna(await daily()), '');
      await setEnd(-1);
      // Com falha no Telegram o acesso continua pendente e a pessoa ainda não é avisada.
      harness.telegram.failures.push({ method: 'banChatMember', code: 400, description: 'Bad Request: not enough rights' });
      assert.equal(toAna(await daily()), '');
      harness.telegram.members.set(`${group.id}:${ana.id}`, { status: 'administrator', can_be_edited: true, can_invite_users: true, user: ana });
      const calls = await daily();
      assert.match(toAna(calls), /terminou/);
      assert.deepEqual(calls.filter((call) => ['banChatMember', 'unbanChatMember'].includes(call.method)).map((call) => [call.method, call.payload.chat_id]), [['banChatMember', vip.id], ['unbanChatMember', vip.id]]);
      assert.ok(calls.some((call) => call.method === 'promoteChatMember' && call.payload.chat_id === group.id && !call.payload.can_invite_users));
      assert.equal(toAna(await daily()), '');
    });

    it('nunca rebaixa quem modera o grupo', async () => {
      harness.telegram.members.set(`${group.id}:${ana.id}`, { status: 'administrator', can_be_edited: true, can_delete_messages: true, user: ana });
      const { revokeTitle } = require('../dist/bots/sorteio/club.access.js');
      harness.takeCalls();
      await revokeTitle(bots.sorteio.bot.telegram, bots.sorteio.runtime, ana.id);
      assert.ok(!harness.takeCalls().some((call) => call.method === 'promoteChatMember'));
      harness.telegram.members.clear();
    });

    it('responde aos comandos ativos da comunidade e ignora comandos admin removidos', async () => {
      for (const command of ['/help', '/start', '/pix', '/regulamento']) assert.ok((await say(bots.sorteio, chatOf(owner), owner, command)).length, command);
      for (const removed of ['/novosorteio', '/sub', '/setbase', '/newadm', '/log']) assert.equal((await say(bots.sorteio, chatOf(owner), owner, removed)).length, 0, removed);
    });
  });

  describe('guardaoi', () => {
    const bot = () => bots.guardaoi;

    it('só responde depois de ativado no grupo pelo painel/runtime', async () => {
      assert.equal((await say(bot(), group, owner, '/help')).length, 0);
      await bot().runtime.registerCommunity({ id: group.id, type: group.type, title: group.title });
      await bot().runtime.saveChannel('log:ban', staff.id, 5);
    });

    it('bane com log e botões, e desbane', async () => {
      const calls = await say(bot(), group, owner, '/ban spam <x>', reply(ana));
      assert.ok(calls.some((call) => call.method === 'banChatMember' && call.payload.user_id === ana.id));
      assert.ok(calls.some((call) => call.payload.chat_id === staff.id && call.payload.message_thread_id === 5 && call.payload.reply_markup));
      assert.ok((await say(bot(), group, owner, `/unban ${ana.id}`)).some((call) => call.method === 'unbanChatMember'));
    });

    it('não oferece desbanir nem mantém a punição quando o Telegram recusa', async () => {
      harness.telegram.failures.push({ method: 'banChatMember', code: 400, description: 'Bad Request: not enough rights' });
      const calls = await say(bot(), group, owner, '/ban spam', reply(ana));
      const log = calls.find((call) => call.payload.chat_id === staff.id);
      assert.match(textOf(log), /NÃO APLICADO/);
      assert.equal(log.payload.reply_markup, undefined);
      assert.match(texts(calls), /recusou a punição/);
      assert.deepEqual((await bot().runtime.moderationStatus(ana.id)).actions, []);
    });

    it('confere o papel no grupo de origem ao usar um botão do log', async () => {
      const [denied] = await tap(bot(), staff, bia, `ban_welcome_${ana.id}_${group.id}`);
      assert.deepEqual([denied.method, /não tem permissão/.test(denied.payload.text)], ['answerCallbackQuery', true]);
    });

    it('silencia e chega ao banimento pelo limite de avisos', async () => {
      assert.ok((await say(bot(), group, owner, '/mute 2h flood', reply(bia))).some((call) => call.method === 'restrictChatMember'));
      assert.ok((await say(bot(), group, owner, '/unmute', reply(bia))).some((call) => call.method === 'restrictChatMember'));
      let banned = false;
      for (let count = 0; count < 6 && !banned; count++) banned = (await say(bot(), group, owner, '/warn teste', reply(ana))).some((call) => call.method === 'banChatMember');
      assert.ok(banned);
      await say(bot(), group, owner, `/unban ${ana.id}`);
    });

    it('não pune quem administra o bot', async () => {
      assert.ok(!(await say(bot(), group, owner, '/ban', reply(owner))).some((call) => call.method === 'banChatMember'));
    });

    it('apaga e pune mensagens da lista negra', async () => {
      await bot().runtime.block(`golpe${run}.com`, owner.id, 'Link proibido');
      const calls = await say(bot(), group, bia, `entra em golpe${run}.com`);
      assert.ok(calls.some((call) => call.method === 'deleteMessage'), JSON.stringify(calls));
      assert.ok(calls.some((call) => call.method === 'banChatMember'));
      await bot().runtime.unblock(`golpe${run}.com`);
      await say(bot(), group, owner, `/unban ${bia.id}`);
    });

    it('recebe quem entra e se despede de quem sai', async () => {
      const newcomer = person(8, 'Novato');
      const joined = await deliver(bot(), harness.message(group, newcomer, { new_chat_members: [newcomer] }));
      assert.ok(joined.some((call) => call.method.startsWith('send') && call.payload.chat_id === group.id), JSON.stringify(joined));
      await deliver(bot(), { update_id: 1, chat_member: { chat: group, from: newcomer, date: 1, old_chat_member: { status: 'member', user: newcomer }, new_chat_member: { status: 'left', user: newcomer } } });
    });

    it('abre e fecha o grupo pelos atalhos', async () => {
      for (const command of ['/close', '/open']) assert.ok((await say(bot(), group, owner, command)).some((call) => call.method === 'setChatPermissions'), command);
    });

    it('responde extras cadastrados', async () => {
      await bot().runtime.saveExtra(`regra${run}`, { text: 'Leia as regras', mediaType: null, telegramFileId: null });
      assert.match(texts(await say(bot(), group, ana, `#regra${run}`)), /Leia as regras/);
      assert.match(texts(await say(bot(), group, ana, `#bomdia gente, #REGRA${run}`)), /Leia as regras/, 'outra hashtag antes do atalho');
      assert.match(texts(await say(bot(), group, ana, '/extralist')), new RegExp(`regra${run}`));
      await bot().runtime.deleteExtra(`regra${run}`);
    });

    it('atende uma pessoa do início ao fim', async () => {
      const topic = { is_topic_message: true, message_thread_id: 6 };
      await bot().runtime.registerCommunity({ id: staff.id, type: staff.type, title: staff.title, isForum: true });
      await bot().runtime.saveChannel('ticket:duvida', staff.id, 6);
      assert.match(texts(await say(bot(), chatOf(ana), ana, '/atendimento')), /Selecione/);
      const opened = await tap(bot(), chatOf(ana), ana, 'atendimento_duvida');
      const notice = opened.find((call) => call.payload.chat_id === staff.id);
      assert.deepEqual([notice.payload.message_thread_id, /Dúvida/.test(textOf(notice))], [6, true]);
      assert.match(texts(await tap(bot(), chatOf(ana), ana, 'atendimento_elogio')), /já possui/);

      const relayed = await say(bot(), chatOf(ana), ana, 'minha dúvida & tal');
      assert.match(textOf(relayed.find((call) => call.payload.chat_id === staff.id)), /dúvida &amp; tal/);
      const ticket = await bot().runtime.findTicket({ userId: ana.id });
      const answer = { reply_to_message: { message_id: ticket.serviceMessageId, date: 1, chat: staff, from: { id: 1, is_bot: true, first_name: 'Bot' }, text: 'x' }, ...topic };
      assert.match(textOf((await say(bot(), staff, owner, 'resolvido', answer)).find((call) => call.payload.chat_id === ana.id)), /resolvido/);
      const linked = await tap(bot(), staff, owner, `create_link_${ticket.id}`, { text: 'Ticket' });
      assert.match(textOf(linked.find((call) => call.payload.chat_id === ana.id)), /t\.me\/\+teste/);
      assert.match(texts(await tap(bot(), staff, owner, `close_ticket_${ticket.id}`, { text: 'Ticket' })), /Atendimento encerrado/);
      assert.equal(await bot().runtime.findTicket({ userId: ana.id }), null);
    });

    it('responde aos comandos mantidos e ignora comandos admin removidos', async () => {
      const commands = ['/help', '/myid', '/livre', '/listtopics', '/parceiro', '/link', '/tag', '/fecharticket', '/ban', '/unban', '/mute', '/unmute', '/warn'];
      for (const command of commands) {
        assert.ok((await say(bot(), chatOf(owner), owner, command)).length + (await say(bot(), group, owner, command)).length, command);
      }
      for (const removed of ['/config', '/logoi', '/rgatendimento', '/addpartner', '/extra', '/blacklist', '/registergroup']) {
        assert.equal((await say(bot(), chatOf(owner), owner, removed)).length, 0, removed);
      }
    });
  });

  describe('presença e políticas', () => {
    const presenceIn = async (id) => (await pool.query(
      `SELECT s.presence, s.presence_error FROM bot_engine.tb_comunidade_bot_setting s JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade
       WHERE s.fk_id_bot = $1 AND c.platform_id = $2`, [id, group.id])).rows[0];
    const moved = (bot, status, date) => deliver(bot, { update_id: date, my_chat_member: {
      chat: group, from: owner, date, old_chat_member: { status: 'member', user: { id: 1 } }, new_chat_member: { status, user: { id: 1 } } } });
    const now = Math.floor(Date.now() / 1000);

    it('a saída de um bot não afeta o outro, e um evento atrasado não a desfaz', async () => {
      await bots.sorteio.runtime.context({ id: owner.id, firstName: 'Dona' }, { id: group.id, type: group.type, title: group.title });
      await moved(bots.sorteio, 'kicked', now + 5);
      assert.deepEqual([(await presenceIn('sorteio')).presence, (await presenceIn('guardaoi')).presence], ['absent', 'present']);
      await moved(bots.sorteio, 'member', now - 600);
      assert.equal((await presenceIn('sorteio')).presence, 'absent');
      await moved(bots.sorteio, 'member', now + 10);
      assert.equal((await presenceIn('sorteio')).presence, 'present');
    });

    it('uma falha do Telegram na conferência não vira saída', async () => {
      const { reconcilePresence } = require('../dist/core/telegram/presence.js');
      const check = () => reconcilePresence(bots.guardaoi.bot.telegram, bots.guardaoi.runtime, group.id);
      harness.telegram.failures.push({ method: 'getChatMember', code: 500, description: 'Internal Server Error' });
      assert.equal((await check()).failed, 1);
      assert.deepEqual([(await presenceIn('guardaoi')).presence, /Internal/.test((await presenceIn('guardaoi')).presence_error)], ['present', true]);
      harness.telegram.failures.push({ method: 'getChatMember', code: 403, description: 'Forbidden: bot was kicked from the supergroup chat' });
      assert.equal((await check()).absent, 1);
      assert.equal((await check()).present, 1);
    });

    it('avisa ou fica em silêncio conforme a política do grupo', async () => {
      const policy = (text) => pool.query(
        `INSERT INTO bot_engine.tb_group_policy (fk_id_bot, fk_id_comunidade, fk_id_command, is_allowed, block_message)
         SELECT 'guardaoi', c.id_comunidade, k.id_command, FALSE, $2 FROM community.tb_comunidade c, bot_engine.tb_command k JOIN bot_engine.tb_module m ON m.id_module = k.fk_id_module
         WHERE c.platform_id = $1 AND m.fk_id_bot = 'guardaoi' AND k.command_trigger = '/extralist'
         ON CONFLICT ON CONSTRAINT uk_group_policy DO UPDATE SET block_message = EXCLUDED.block_message`, [group.id, text]);
      await policy('Use no grupo <b>oficial</b>.');
      assert.equal(texts(await say(bots.guardaoi, group, ana, '/extralist')), 'Use no grupo <b>oficial</b>.');
      assert.equal((await say(bots.guardaoi, group, ana, '/extralist')).length, 0, 'não repete o aviso em seguida');
      await policy(null);
      assert.equal((await say(bots.guardaoi, group, bia, '/extralist')).length, 0);
      assert.doesNotMatch(texts(await say(bots.guardaoi, group, ana, '/help')), /extralist/);
      await pool.query('DELETE FROM bot_engine.tb_group_policy');
    });
  });

  describe('rotas internas', () => {
    let app;
    const post = (path, body, headers = { 'x-gateway-secret': 'segredo' }) => app.inject({ method: 'POST', url: path, payload: body, headers });

    before(async () => {
      const { registerInternalRoutes } = require('../dist/core/internalRoutes.js');
      const { registerFortmeDeliveryRoute } = require('../dist/bots/fortme/index.js');
      app = require('fastify')();
      await app.register(require('@fastify/multipart'));
      const running = Object.entries(bots).map(([id, { bot, runtime }]) => ({ id, kind: id, telegraf: bot, runtime }));
      const registry = { get: (id) => running.find((item) => item.id === id), ofKind: (kind) => running.filter((item) => item.kind === kind), owner: (kind) => running.find((item) => item.kind === kind) };
      await registerInternalRoutes(app, registry);
      registerFortmeDeliveryRoute(app, registry);
    });
    after(() => app.close());

    it('recusam chamadas sem o segredo', async () => {
      for (const path of ['/api/cache/invalidate', '/internal/giveaways/publish', '/internal/fortme/delivery']) assert.equal((await post(path, {}, {})).statusCode, 401, path);
    });

    it('aplicam no Telegram as permissões alteradas no painel', async () => {
      await bots.guardaoi.runtime.registerCommunity({ id: group.id, type: group.type, title: group.title });
      const { runtime } = bots.guardaoi;
      const current = await runtime.community(group.id);
      const { redisClient } = require('../dist/core/redis.js');
      // O painel grava direto na API: o cache do gateway continua com o valor antigo até o aviso.
      const { apiRequest } = require('../dist/core/api/client.js');
      await apiRequest('PATCH', `/bot-runtime/guardaoi/communities/${group.id}`, { config: { permissions: { general: { sendPolls: !current.config.permissions.general.sendPolls } } } });
      assert.ok(await redisClient.get('fnbr:runtime:v1:guardaoi:communities'));
      harness.takeCalls();
      assert.equal((await post('/api/cache/invalidate', { botId: 'guardaoi', chatId: String(group.id), syncPermissions: true })).statusCode, 200);
      assert.deepEqual(harness.takeCalls().map((call) => call.method), ['setChatPermissions']);
    });

    it('publicam o sorteio criado no painel', async () => {
      const giveaway = await bots.sorteio.runtime.createGiveaway({ chatId: group.id, requestedBy: owner.id, title: 'Do painel', description: 'Boa sorte' });
      harness.takeCalls();
      const response = await post('/internal/giveaways/publish', { giveaway });
      assert.equal(response.statusCode, 200);
      const [sent] = harness.takeCalls();
      assert.deepEqual([sent.method, sent.payload.text.includes('Do painel')], ['sendMessage', true]);
      assert.equal(typeof response.json().messageId, 'number');
    });

    /** Igual ao envio do image-worker. */
    const multipart = (metadata) => {
      const form = new FormData();
      form.set('metadata', JSON.stringify(metadata));
      form.set('file', new Blob([Buffer.from('imagem')], { type: 'image/png' }), 'card.png');
      return new Request('http://x', { method: 'POST', body: form });
    };
    const sendImage = async (metadata) => {
      const request = multipart(metadata);
      return app.inject({ method: 'POST', url: '/internal/fortme/delivery', payload: Buffer.from(await request.arrayBuffer()), headers: { 'x-gateway-secret': 'segredo', 'content-type': request.headers.get('content-type') } });
    };
    const job = (jobId) => ({ jobId, botId: 'fortme', chatId: group.id, userId: ana.id, commandMessageId: 5, temporaryMessageId: 6, caption: 'Card', buttons: [], ephemeral: false, discardMessage: false, status: 'ready' });

    it('entregam a imagem uma única vez, mesmo que a API falhe na confirmação', async () => {
      const metadata = job('00000000-0000-4000-8000-000000000001');
      harness.takeCalls();
      // O trabalho não existe na API: a foto sai, a confirmação falha e a repetição não envia outra.
      assert.notEqual((await sendImage(metadata)).statusCode, 200);
      const methods = harness.takeCalls().map((call) => call.method);
      assert.deepEqual(methods, ['sendPhoto', 'deleteMessage']);
      await sendImage(metadata);
      assert.deepEqual(harness.takeCalls(), []);
    });

    it('distinguem recusa definitiva de falha passageira', async () => {
      harness.telegram.failures.push({ method: 'sendPhoto', code: 403, description: 'Forbidden: bot was kicked' });
      assert.equal((await sendImage(job('00000000-0000-4000-8000-000000000002'))).statusCode, 422);
      harness.telegram.failures.push({ method: 'sendPhoto', code: 500, description: 'Internal' });
      assert.equal((await sendImage(job('00000000-0000-4000-8000-000000000003'))).statusCode, 502);
    });

    it('trocam a espera pelo aviso quando a imagem não pôde ser gerada', async () => {
      harness.takeCalls();
      assert.equal((await post('/internal/fortme/delivery', { ...job('00000000-0000-4000-8000-000000000004'), status: 'failed' })).statusCode, 200);
      const [edit] = harness.takeCalls();
      assert.deepEqual([edit.method, /Não foi possível gerar/.test(edit.payload.text)], ['editMessageText', true]);
    });
  });

  describe('fortme', () => {
    const bot = () => bots.fortme;

    it('mostra o que a API responde em cada comando', async () => {
      const { rows } = await pool.query(`SELECT command_trigger FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module WHERE m.fk_id_bot = 'fortme' ORDER BY id_command`);
      for (const { command_trigger: command } of rows) {
        const sent = [...await say(bot(), group, owner, command), ...await say(bot(), chatOf(owner), owner, command)];
        assert.ok(sent.some((call) => call.method !== 'sendChatAction'), command);
      }
    });

    it('ignora comandos que não existem', async () => {
      assert.equal((await say(bot(), group, ana, '/naoexiste')).length, 0);
    });

    it('navega pelos botões da ajuda e do duelo', async () => {
      const calls = await say(bot(), group, owner, '/x1', reply(ana));
      const markup = calls.find((call) => call.payload.reply_markup)?.payload.reply_markup;
      assert.ok(markup, JSON.stringify(calls));
      const { inline_keyboard: rows } = typeof markup === 'string' ? JSON.parse(markup) : markup;
      const answers = await tap(bot(), group, ana, rows[0][0].callback_data, { text: 'duelo', from: { id: 1, is_bot: true } });
      assert.ok(answers.length);
    });
  });
});
