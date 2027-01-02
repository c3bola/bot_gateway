// Os quatro bots contra uma fnbr-api real e um Telegram de mentira. Só roda com:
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
  /** Quem vê: o id da pessoa numa mensagem efêmera, `undefined` numa pública. */
  const receiverOf = ({ payload: { ephemeral_message_parameters: personal } }) => (typeof personal === 'string' ? JSON.parse(personal) : personal)?.receiver_user_id;
  const texts = (calls) => calls.map(textOf).join('\n');
  const reply = (from, fields = {}) => ({ reply_to_message: { message_id: harness.nextMessageId(), date: 1, chat: group, from, text: 'oi', ...fields } });

  before(async () => {
    await harness.start({ FNBR_API_BASE_URL: url });
    pool = require('../dist/core/database.js').dbPool;
    bots.sorteio = harness.createBot('sorteio', require('../dist/bots/sorteio/sorteio.entry.js').setupSorteio);
    bots.guardaoi = harness.createBot('guardaoi', require('../dist/bots/guardaoi/guardaoi.entry.js').setupGuardaoi);
    bots.fortme = harness.createBot('fortme', require('../dist/bots/fortme/index.js').setupFortme);
    bots.fortcards = harness.createBot('fortcards', require('../dist/bots/fortcards/fortcards.entry.js').setupFortcards);
    // Grupos e canais de execuções anteriores não podem entrar nas ações em massa.
    await pool.query(`UPDATE community.tb_comunidade SET status = 'inactive'`);
    await pool.query('DELETE FROM bot_engine.tb_bot_channel');
    // Com os quatro no ar, /help, /start, /ajuda e /tag são disputados. Num banco novo, o FortCards nasce desligado.
    await pool.query(`UPDATE bot_engine.tb_bot SET status = 'online' WHERE id_bot = ANY($1)`, [Object.keys(bots)]);
    for (const [id, { runtime }] of Object.entries(bots)) {
      const { userId } = await runtime.context({ id: owner.id, firstName: owner.first_name });
      await pool.query(`INSERT INTO bot_engine.tb_bot_admin (fk_id_bot, fk_id_user, role) VALUES ($1, $2, 'owner')`, [id, userId]);
      // Banir direto é só do Super Admin da aplicação: o papel no bot não basta.
      await pool.query(`UPDATE iam.tb_user SET fk_id_role = (SELECT id_role FROM iam.tb_role WHERE name = 'SuperAdmin') WHERE id_user = $1`, [userId]);
    }
    const toChat = ({ id, type, title }) => ({ id, type, title });
    for (const chat of [group, vip]) await bots.sorteio.runtime.context({ id: owner.id, firstName: 'Dona' }, toChat(chat));
    await pool.query('UPDATE community.tb_comunidade SET is_vip = TRUE WHERE platform_id = $1', [vip.id]);
  });
  after(async () => {
    await pool?.end();
    await harness.stop();
  });

  it('responde com o texto do painel nos quatro bots e conta um uso', async () => {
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
      const notices = calls.filter((call) => call.method === 'sendMessage' && /Você ganhou/.test(textOf(call)));
      assert.deepEqual(notices.map((call) => call.payload.chat_id).sort(), [ana.id, bia.id], JSON.stringify(notices));
      const [again] = await tap(bots.sorteio, group, owner, `sortear_${giveaway.id}`);
      assert.match(again.payload.text, /já foi encerrada/);
    });

    it('libera os recursos do Clubinho só para assinantes', async () => {
      await bots.sorteio.runtime.registerPayment({ user: { id: ana.id, firstName: ana.first_name }, requestedBy: owner.id, months: 3, amount: 9, receiptFileId: `c${run}`, receiptUniqueId: `c${run}` });
      assert.match(texts(await say(bots.sorteio, chatOf(ana), ana, '/caixa')), /^$/, 'o caixa é só da equipe, no painel');
      assert.match(texts(await say(bots.sorteio, chatOf(ana), ana, '/settag Pro Player')), /Tag definida/);
      assert.match(texts(await say(bots.sorteio, chatOf(ana), ana, '/settag um título comprido demais')), /muito longa/);
    });

    it('o /plano mostra o que a pessoa tem e leva ao grupo do Clubinho, sem expor o convite', async () => {
      const labels = (calls) => calls.flatMap(({ payload }) => payload.reply_markup?.inline_keyboard?.flat() ?? []);
      const mine = await say(bots.sorteio, chatOf(ana), ana, '/plano');
      assert.match(texts(mine), /Seu plano: [\s\S]*faltam 90 dias[\s\S]*Pro Player[\s\S]*O que você tem/);
      assert.match(labels(mine)[0].url, /^https:\/\/t\.me\/c\//, 'quem já está no grupo recebe o endereço dele');
      assert.ok(labels(mine).some((item) => item.callback_data === 'club_pix'));
      for (const alias of ['/assinatura', '/meuplano']) assert.match(texts(await say(bots.sorteio, chatOf(ana), ana, alias)), /Seu plano/);

      harness.telegram.members.set(`${vip.id}:${ana.id}`, { status: 'left', user: ana });
      const outside = await say(bots.sorteio, chatOf(ana), ana, '/plano');
      assert.equal(labels(outside)[0].url, 'https://t.me/+teste');
      assert.equal(outside.filter((call) => call.method === 'createChatInviteLink').length, 1);
      assert.ok(!(await say(bots.sorteio, chatOf(ana), ana, '/plano')).some((call) => call.method === 'createChatInviteLink'), 'o convite é reaproveitado');
      const inGroup = await say(bots.sorteio, group, ana, '/plano');
      assert.ok(inGroup.filter((call) => call.method === 'sendMessage').every((call) => receiverOf(call) === ana.id));
      await pool.query(`UPDATE bot_engine.tb_command SET is_ephemeral = FALSE WHERE command_trigger = '/plano'`);
      const seen = await say(bots.sorteio, group, ana, '/plano');
      await pool.query(`UPDATE bot_engine.tb_command SET is_ephemeral = TRUE WHERE command_trigger = '/plano'`);
      assert.match(labels(seen)[0].url, /\?start=plano$/, 'numa resposta pública o convite não aparece');
      harness.telegram.members.clear();

      const none = await say(bots.sorteio, chatOf(bia), bia, '/plano');
      assert.match(texts(none), /ainda não assina/);
      assert.deepEqual(labels(none).map((item) => item.callback_data), ['club_pix', 'mp_reg_start']);
      assert.match(texts(await tap(bots.sorteio, chatOf(bia), bia, 'club_pix')), /PIX/i);
      assert.match((await tap(bots.sorteio, group, bia, 'club_pix'))[0].payload.url, /\?start=pix$/);
    });

    it('só fica no grupo do Clubinho quem tem a assinatura ativa', async () => {
      const outsider = person(98, 'Visita');
      const enter = (bot, user) => deliver(bot, { update_id: Date.now() % 1e9, chat_member: {
        chat: vip, from: user, date: 1, old_chat_member: { status: 'left', user }, new_chat_member: { status: 'member', user } } });
      const kicks = (calls) => calls.filter((call) => /^(un)?banChatMember$/.test(call.method)).map((call) => [call.method, call.payload.user_id]);
      const calls = await enter(bots.sorteio, outsider);
      assert.deepEqual(kicks(calls), [['banChatMember', outsider.id], ['unbanChatMember', outsider.id]], 'sai, mas pode voltar quando assinar');
      const notice = calls.find((call) => call.payload.chat_id === outsider.id);
      assert.match(textOf(notice), /assinatura do Clubinho ativa/);
      assert.equal(notice.payload.reply_markup.inline_keyboard[0][0].callback_data, 'club_pix');
      const added = await deliver(bots.sorteio, harness.message(vip, ana, { new_chat_members: [outsider] }));
      assert.equal(kicks(added).length, 2, 'também quando alguém adiciona');
      await bots.guardaoi.runtime.registerCommunity({ id: vip.id, type: vip.type, title: vip.title });
      const moderated = await enter(bots.guardaoi, outsider);
      assert.equal(kicks(moderated).length, 2);
      assert.ok(!moderated.some((call) => call.payload.chat_id === vip.id && call.method === 'sendMessage'), 'sem boas-vindas para quem sai');

      for (const user of [ana, owner]) assert.deepEqual(kicks(await enter(bots.sorteio, user)), [], user.first_name);
      await bots.sorteio.runtime.saveChannel('log:subscription', staff.id);
      harness.telegram.members.set(`${vip.id}:${outsider.id}`, { status: 'administrator', can_delete_messages: true, user: outsider });
      const manual = await enter(bots.sorteio, outsider);
      assert.deepEqual(kicks(manual), [], 'o Telegram não deixa retirar um administrador');
      assert.match(texts(manual.filter((call) => call.payload.chat_id === staff.id)), /Retire o cargo/, 'a equipe é avisada');
      harness.telegram.members.clear();
      const { clubRights } = bots.sorteio.runtime;
      bots.sorteio.runtime.clubRights = async () => { throw new Error('API fora do ar'); };
      assert.deepEqual(kicks(await enter(bots.sorteio, outsider)), [], 'sem resposta da API ninguém é retirado');
      bots.sorteio.runtime.clubRights = clubRights;
      await pool.query(`UPDATE bot_engine.tb_comunidade_bot_setting SET is_enabled = FALSE WHERE fk_id_bot = 'guardaoi'`);
      harness.store.clear();
    });

    it('o /acoes lista as abertas com a chance da pessoa e o caminho para participar', async () => {
      const open = await bots.sorteio.runtime.createGiveaway({ chatId: group.id, requestedBy: owner.id, title: 'Passe & Skin' });
      assert.ok(open.chanceText);
      await bots.sorteio.runtime.updateGiveaway(open.id, { telegramMessageId: 77 });
      const joined = await tap(bots.sorteio, group, bia, `participar_${open.id}`);
      assert.match(joined[0].payload.text, /está participando/);
      assert.ok(joined[0].payload.text.length <= 200);
      const calls = await say(bots.sorteio, chatOf(bia), bia, '/acoes');
      assert.match(texts(calls), /Passe &amp; Skin[\s\S]*Você está participando[\s\S]*só você está participando[\s\S]*já ganhou/);
      assert.doesNotMatch(joined[0].payload.text + texts(calls), /\d×|bônus/i, 'os números da regra ficam no painel');
      assert.match(calls.find((call) => call.payload.reply_markup).payload.reply_markup.inline_keyboard.flat().find((item) => /Passe & Skin/.test(item.text)).url, /\/77$/);
      await bots.sorteio.runtime.cancelGiveaway(open.id);
    });

    it('no /upgrade a pessoa escolhe plano e meses, confirma o valor e recebe o Pix', async () => {
      const leo = person(97, 'Leo');
      const elite = `id_plan_version = (SELECT v.id_plan_version FROM economy.tb_club_plan_version v JOIN economy.tb_club_plan p ON p.id_plan = v.fk_id_plan WHERE p.code = 'elite' ORDER BY v.version DESC LIMIT 1)`;
      const { rows: [{ price }] } = await pool.query(`SELECT monthly_price AS price FROM economy.tb_club_plan_version WHERE ${elite}`);
      await pool.query(`UPDATE economy.tb_club_plan_version SET monthly_price = 10 WHERE ${elite}`);
      await bots.sorteio.runtime.registerPayment({ user: { id: leo.id, firstName: 'Leo' }, requestedBy: owner.id, months: 3, amount: 9, receiptFileId: `u${run}`, receiptUniqueId: `u${run}` });
      const chat = chatOf(leo);
      const buttonsOf = (calls) => calls.flatMap(({ payload }) => payload.reply_markup?.inline_keyboard?.flat() ?? []);
      const press = async (calls, pattern) => tap(bots.sorteio, chat, leo, buttonsOf(calls).find(({ text }) => pattern.test(text)).callback_data);
      const months = await press(await say(bots.sorteio, chat, leo, '/upgrade'), /Elite/);
      assert.deepEqual(buttonsOf(months).slice(0, 3).map(({ text }) => text.replace(/\s/g, ' ')), ['1 mês · R$ 7,00', '2 meses · R$ 14,00', '3 meses · R$ 21,00']);
      const confirm = await press(months, /^2 meses/);
      assert.match(texts(confirm), /14,00[\s\S]*continuam no plano de antes/);
      assert.equal((await bots.sorteio.runtime.clubUpgrades(leo.id)).order, null, 'nada é pedido antes da confirmação');
      assert.match(texts(await press(confirm, /Confirmar/)), /Falta só o PIX[\s\S]*2 meses[\s\S]*14,00/);
      assert.match(texts(await say(bots.sorteio, chat, leo, '/plano')), /esperando o seu PIX/);
      const order = await say(bots.sorteio, chat, leo, '/upgrade');
      assert.match(texts(order), /Falta só o PIX/);
      assert.match(texts(await press(order, /Cancelar/)), /cancelado/);
      assert.equal((await bots.sorteio.runtime.clubUpgrades(leo.id)).order, null);
      await pool.query(`UPDATE economy.tb_club_plan_version SET monthly_price = $1 WHERE ${elite}`, [price]);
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
      // Só o moderador do grupo mexe no cargo.
      await bots.guardaoi.runtime.registerCommunity({ id: group.id, type: group.type, title: group.title });
      harness.telegram.members.set(`${group.id}:${ana.id}`, { status: 'administrator', can_be_edited: true, can_invite_users: true, user: ana });
      const calls = await daily();
      await pool.query(`UPDATE bot_engine.tb_comunidade_bot_setting SET is_enabled = FALSE WHERE fk_id_bot = 'guardaoi'`);
      harness.store.clear();
      assert.match(toAna(calls), /terminou/);
      assert.deepEqual(calls.filter((call) => ['banChatMember', 'unbanChatMember'].includes(call.method)).map((call) => [call.method, call.payload.chat_id]), [['banChatMember', vip.id], ['unbanChatMember', vip.id]]);
      assert.ok(calls.some((call) => call.method === 'promoteChatMember' && call.payload.chat_id === group.id && !call.payload.can_invite_users));
      assert.equal(toAna(await daily()), '');
    });

    it('nunca rebaixa quem modera o grupo', async () => {
      harness.telegram.members.set(`${group.id}:${ana.id}`, { status: 'administrator', can_be_edited: true, can_delete_messages: true, user: ana });
      const { removeClubAccess } = require('../dist/core/telegram/clubTitle.js');
      harness.takeCalls();
      await removeClubAccess(ana.id);
      assert.ok(!harness.takeCalls().some((call) => call.method === 'promoteChatMember'));
      harness.telegram.members.clear();
    });

    it('registra pelo /sub o comprovante encaminhado e recusa o que não identifica o assinante', async () => {
      const cris = person(40, 'Cris');
      const receipt = (id, fields) => ({ reply_to_message: { message_id: harness.nextMessageId(), date: 1, chat: chatOf(owner), from: owner, photo: [{ file_id: 'p', file_unique_id: 'p' }, { file_id: `g${id}${run}`, file_unique_id: `u${id}${run}` }], forward_origin: { type: 'user', date: 1, sender_user: cris }, ...fields } });
      const sub = (args, fields) => say(bots.sorteio, chatOf(owner), owner, `/sub${args}`, fields).then(texts);
      assert.match(await say(bots.sorteio, chatOf(ana), ana, '/sub').then(texts), /Apenas administradores/);
      const inGroup = await say(bots.sorteio, group, owner, '/sub');
      assert.match(texts(inGroup), /responda a ele/, 'funciona no grupo');
      assert.deepEqual([...new Set(inGroup.filter((call) => call.payload.chat_id === group.id && /^send(Message|Photo)$/.test(call.method)).map(receiverOf))], [owner.id], JSON.stringify(inGroup));
      assert.match(await sub(''), /responda a ele/);
      assert.match(await sub('', receipt(1, { forward_origin: undefined })), /encaminhado/);
      assert.match(await sub('', receipt(1, { forward_origin: { type: 'hidden_user', date: 1, sender_user_name: 'Cris' } })), /identificar/);
      assert.match(await sub('', receipt(1, { photo: undefined, text: 'paguei' })), /foto ou um arquivo/);
      assert.match(await sub(' três', receipt(1)), /Formato inválido/);
      const done = await say(bots.sorteio, chatOf(owner), owner, '/sub 3#9', receipt(1));
      assert.match(texts(done), /Assinatura registrada[\s\S]*90 dias \(3 meses\)[\s\S]*9,00/);
      const notice = done.find((call) => call.payload.chat_id === cris.id);
      assert.match(textOf(notice), /Assinatura confirmada[\s\S]*Restam:<\/b> 90 dias[\s\S]*Seus benefícios/);
      assert.match(notice.payload.reply_markup.inline_keyboard[0][0].url, /^https:\/\/t\.me\/c\/\d+\/1$/, 'quem já está no Clubinho recebe o endereço do grupo');
      assert.match(await sub('', receipt(1)), /já foi registrado/);
      const { rows } = await pool.query(`SELECT months_added, amount_paid::float8 AS amount FROM economy.tb_subscription_transaction WHERE receipt_file_unique_id = $1`, [`u1${run}`]);
      assert.deepEqual(rows, [{ months_added: 3, amount: 9 }]);
    });

    it('no grupo, o que a pessoa vai digitar continua no privado', async () => {
      const link = (calls) => calls.flatMap((call) => call.payload.reply_markup?.inline_keyboard?.flat() ?? []).find((button) => button.url)?.url;
      const gil = person(41, 'Gil');
      for (const [command, step] of [['/paguei', 'paguei'], ['/cadastro', 'paguei'], ['/comprovante', 'paguei']]) {
        const calls = await say(bots.sorteio, group, gil, command);
        assert.ok(calls.length && calls.every((call) => receiverOf(call) === gil.id), command);
        assert.match(link(calls), new RegExp(`\\?start=${step}$`));
      }
      assert.match(texts(await say(bots.sorteio, chatOf(gil), gil, '/start cadastro')), /ID da transação/i);
      assert.match(texts(await say(bots.sorteio, chatOf(gil), gil, '/start comprovante')), /comprovante/i);
      assert.match(texts(await say(bots.sorteio, group, gil, '/pix')), /chave PIX/i);
    });

    it('o ID do comprovante colado no privado encontra o PIX', async () => {
      const lia = person(42, 'Lia');
      const pixId = `E31872495202612291942${String(run).padStart(11, 'a')}`;
      assert.match(texts(await say(bots.sorteio, chatOf(lia), lia, pixId)), /Ainda não encontramos/);
      await pool.query(`INSERT INTO economy.tb_mp_pix_payment (mp_payment_id, status, amount, mp_status, raw_payload) VALUES ($1, 'unmatched', 3, 'approved', $2)`, [`t${run}`, JSON.stringify({ e2e_id: `PIX${pixId}` })]);
      assert.match(texts(await say(bots.sorteio, chatOf(lia), lia, `ID da transação: ${pixId}`)), /Encontrei o seu PIX de R\$\s?3,00/);
      assert.equal((await say(bots.sorteio, group, lia, pixId)).length, 0, 'no grupo não responde');
      const { rows: [saved] } = await pool.query('SELECT status, match_method FROM economy.tb_mp_pix_payment WHERE mp_payment_id = $1', [`t${run}`]);
      assert.deepEqual(saved, { status: 'awaiting_choice', match_method: 'receipt' });
      const gil = person(41, 'Gil');
      assert.match(texts(await say(bots.sorteio, chatOf(gil), gil, pixId)), /já foi usado/);
    });

    it('sem poder esconder a resposta, o que é pessoal não aparece para o grupo', async () => {
      harness.telegram.failures.push({ method: 'sendMessage', code: 400, description: 'Bad Request: not enough rights' });
      const calls = await say(bots.sorteio, group, ana, '/plano');
      const seen = calls.filter((call) => !receiverOf(call));
      assert.equal(seen.length, 1);
      assert.match(textOf(seen[0]), /dados seus/);
    });

    it('não manda dica de cadastro a quem interage, e o botão das antigas ainda responde', async () => {
      const dora = person(8, 'Dora');
      const isTip = (call) => /ID da transação/.test(textOf(call)) && /Dica/.test(textOf(call));
      for (const command of ['/pix', '/plano']) assert.deepEqual((await say(bots.sorteio, chatOf(dora), dora, command)).filter(isTip), []);
      for (const data of ['mp_tip_off', 'mp_tip_on']) assert.match(texts(await tap(bots.sorteio, chatOf(dora), dora, data)), /não existe mais/);
    });

    it('responde aos comandos ativos da comunidade e ignora comandos admin removidos', async () => {
      for (const command of ['/help', '/start', '/pix', '/regulamento']) assert.ok((await say(bots.sorteio, chatOf(owner), owner, command)).length, command);
      for (const removed of ['/novosorteio', '/setbase', '/newadm', '/log']) assert.equal((await say(bots.sorteio, chatOf(owner), owner, removed)).length, 0, removed);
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

    it('quem é desbanido fica sabendo no privado, e só se estava banido', async () => {
      const lift = (calls) => calls.filter((call) => call.payload.chat_id === ana.id).map(textOf).join();
      await say(bot(), group, owner, '/ban engano', reply(ana));
      const undone = await say(bot(), group, owner, `/unban ${ana.id}`);
      assert.match(lift(undone), /banimento foi retirado/);
      assert.match(texts(undone), /avisada no privado/);
      assert.equal(lift(await say(bot(), group, owner, `/unban ${ana.id}`)), '');
      harness.telegram.members.set(`${group.id}:${ana.id}`, { status: 'kicked', user: ana });
      assert.match(lift(await say(bot(), group, owner, `/unban ${ana.id}`)), /banimento foi retirado/, 'banida à mão no Telegram');
      const { applyModeration } = require('../dist/bots/guardaoi/moderation.actions.js');
      const order = { operation: 'revoke', telegramUserId: ana.id, chatIds: [group.id], by: 'Dona', action: { type: 'ban', groupName: null } };
      assert.equal((await applyModeration(bot().bot.telegram, bot().runtime, order)).wasBanned, true);
      harness.telegram.members.clear();
      assert.deepEqual(await applyModeration(bot().bot.telegram, bot().runtime, order), { failedChatIds: [], log: null, wasBanned: false });
      harness.takeCalls();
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

    it('publica os avisos de fechar e abrir, também pelo painel', async () => {
      await bot().runtime.updateCommunity(group.id, { config: { messages: { close: 'Fechou às {{start}}', open: '{{greeting}}, abriu!' } } });
      const closed = await say(bot(), group, owner, '/close');
      assert.match(texts(closed), /Fechou às \d/);
      const [pinned] = closed.filter((call) => call.method === 'pinChatMessage');
      assert.doesNotMatch(texts(closed), /permissões foram removidas/, 'o aviso já responde no próprio grupo');
      const { setGroupStateFromPanel } = require('../dist/bots/guardaoi/nightmode.js');
      harness.takeCalls();
      await setGroupStateFromPanel(bot().bot.telegram, bot().runtime, group.id, 'open');
      const opened = harness.takeCalls();
      assert.match(texts(opened), /abriu!/);
      assert.ok(opened.some((call) => call.method === 'deleteMessage' && call.payload.message_id === pinned.payload.message_id));
      await bot().runtime.updateCommunity(group.id, { config: { messages: { close: '', open: '' } } });
    });

    it('/start cumprimenta e /commands mostra o menu, sem a parte da equipe para os demais', async () => {
      assert.match(texts(await say(bot(), chatOf(ana), ana, '/start')), /Bem-vindo ao bot/);
      const menuOf = async (user) => (await say(bot(), chatOf(user), user, '/commands'))[0].payload.reply_markup.inline_keyboard.flat().map((item) => item.callback_data);
      assert.ok(!(await menuOf(ana)).includes('cmd_admin'));
      assert.ok((await menuOf(owner)).includes('cmd_admin'));
      assert.match(texts(await tap(bot(), chatOf(owner), owner, 'cmd_admin')), /\/ban/);
      assert.doesNotMatch(texts(await tap(bot(), chatOf(ana), ana, 'cmd_admin')), /\/ban/);
    });

    it('salva e apaga extras pelo Telegram, só para a equipe', async () => {
      assert.match(texts(await say(bot(), group, ana, '/extra dica', reply(bia))), /ACESSO NEGADO/);
      assert.match(texts(await say(bot(), group, owner, '/extra dica')), /Responda à mensagem/);
      const media = { text: undefined, caption: 'Olha só', caption_entities: [{ type: 'bold', offset: 0, length: 4 }], photo: [{ file_id: 'arte', file_unique_id: 'a' }] };
      assert.match(texts(await say(bot(), group, owner, `/extra #Dica${run}`, reply(bia, media))), new RegExp(`Use #dica${run} para ativar`));
      const [sent] = await say(bot(), group, ana, `#dica${run}`);
      assert.deepEqual([sent.method, sent.payload.photo, sent.payload.caption], ['sendPhoto', 'arte', '<b>Olha</b> só']);
      assert.match(texts(await say(bot(), group, owner, `/extradel dica${run}`)), /removido/);
      assert.equal((await say(bot(), group, ana, `#dica${run}`)).length, 0);
    });

    it('registra o pacote de um emoji premium, com nome, imagens e sem repetir', async () => {
      const id = (number) => `${run}${number}`;
      const sticker = (number, fields) => ({ file_id: `e${number}`, type: 'custom_emoji', emoji: '🔥', custom_emoji_id: id(number), set_name: `pacote_${run}`, is_animated: false, is_video: false, ...fields });
      const stickers = [sticker(1), sticker(2, { is_animated: true, thumbnail: { file_id: 'mini' } }), sticker(3, { is_video: true })];
      harness.telegram.stickers = { custom: stickers.slice(0, 1), set: { name: `pacote_${run}`, title: 'Pacote & teste', stickers } };
      const entities = [{ type: 'custom_emoji', offset: 15, length: 2, custom_emoji_id: id(1) }];
      assert.match(texts(await say(bot(), group, ana, '/registraemoji 🔥', { entities })), /ACESSO NEGADO/);
      assert.match(texts(await say(bot(), group, owner, '/registraemoji 🔥')), /Como registrar/);
      const first = texts(await say(bot(), group, owner, '/registraemoji 🔥 fogo', { entities }));
      assert.match(first, /Pacote &amp; teste<\/b>: 3 emojis, 3 novos/);
      assert.ok(first.includes(`<tg-emoji emoji-id="${id(1)}">🔥</tg-emoji>`));
      const saved = () => pool.query('SELECT id_emoji AS id, title, format, image_url AS image FROM bot_engine.tb_custom_emoji WHERE set_name = $1 ORDER BY position', [`pacote_${run}`]).then((result) => result.rows);
      for (let attempt = 0; attempt < 50 && (await saved()).filter((row) => row.image).length < 2; attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(await saved(), [
        { id: id(1), title: 'fogo', format: 'static', image: `/uploads/emojis/${id(1)}.png` }, { id: id(2), title: null, format: 'animated', image: `/uploads/emojis/${id(2)}.png` },
        { id: id(3), title: null, format: 'video', image: null }]);
      // Pelo apelido, respondendo a quem mandou o emoji: nada é novo e o nome fica.
      assert.match(texts(await say(bot(), group, owner, '/registroemoji', reply(ana, { text: '🔥', entities: [{ ...entities[0], offset: 0 }] }))), /3 emojis, 0 novos/);
      assert.equal((await saved())[0].title, 'fogo');
      // Sem acesso ao pacote, registra só o que foi enviado.
      harness.telegram.failures.push({ method: 'getStickerSet', code: 400, description: 'Bad Request: STICKERSET_INVALID' });
      assert.match(texts(await say(bot(), group, owner, '/registraemoji 🔥', { entities })), /só o que você enviou/);
    });

    it('só o Super Admin bane direto; a equipe do bot não', async () => {
      const helper = person(41, 'Ajudante');
      const { userId } = await bot().runtime.context({ id: helper.id, firstName: 'Ajudante' });
      await pool.query(`INSERT INTO bot_engine.tb_bot_admin (fk_id_bot, fk_id_user, role) VALUES ('guardaoi', $1, 'admin')`, [userId]);
      harness.store.clear();
      const refused = await say(bot(), group, helper, '/ban spam', reply(bia));
      assert.match(texts(refused), /Só um Super Admin/);
      assert.ok(!refused.some((call) => call.method === 'banChatMember'));
      assert.match(texts(await tap(bot(), group, helper, `ban_welcome_${bia.id}_${group.id}`)), /Só um Super Admin/);
      assert.ok((await say(bot(), group, helper, '/mute 1h', reply(bia))).some((call) => call.method === 'restrictChatMember'));
      // O Telegram recusou soltar: a punição continua registrada.
      harness.telegram.failures.push({ method: 'restrictChatMember', code: 400, description: 'Bad Request: not enough rights' });
      assert.match(texts(await say(bot(), group, helper, '/unmute', reply(bia))), /a punição continua/);
      assert.equal((await bot().runtime.moderationStatus(bia.id)).actions.length, 1);
      await say(bot(), group, helper, '/unmute', reply(bia));
      assert.equal((await bot().runtime.moderationStatus(bia.id)).actions.length, 0);
    });

    it('reconhece quem entra pela comunidade e só apaga o aviso do Telegram se configurado', async () => {
      const enter = async (offset) => {
        const newcomer = person(offset, 'Novato');
        const calls = await deliver(bot(), harness.message(group, newcomer, { community_chat_joined: { community: { id: 1, title: 'FNBR' } } }));
        assert.ok(calls.some((call) => call.method === 'sendMessage' && /Novato/.test(textOf(call))), JSON.stringify(calls));
        return calls.some((call) => call.method === 'deleteMessage' && call.payload.message_id < 1000);
      };
      assert.equal(await enter(42), true);
      await bot().runtime.updateCommunity(group.id, { config: { welcome: { deleteNative: false } } });
      assert.equal(await enter(43), false);
      await bot().runtime.updateCommunity(group.id, { config: { welcome: { deleteNative: true } } });
    });

    it('não registra o aceite das regras quando o Telegram não confirma o canal', async () => {
      const rules = { id: group.id - 8, type: 'channel', title: `Regras ${run}` };
      await bot().runtime.registerCommunity(rules);
      await bot().runtime.saveChannel('rules', rules.id);
      harness.telegram.failures.push({ method: 'getChatMember', code: 503, description: 'Service Unavailable' });
      assert.match(texts(await tap(bot(), chatOf(bia), bia, `accept_rules_${bia.id}`)), /não confirmou/);
      const accepted = () => pool.query(`SELECT 1 FROM community.tb_comunidade_member WHERE rules_accepted_at IS NOT NULL`).then((result) => result.rowCount);
      const before = await accepted();
      harness.store.clear();
      await tap(bot(), chatOf(bia), bia, `accept_rules_${bia.id}`);
      assert.ok(await accepted() > before);
      await pool.query(`DELETE FROM bot_engine.tb_bot_channel WHERE purpose = 'rules'`);
      harness.store.clear();
    });

    it('mantém o atendimento aberto mesmo sem grupo da equipe', async () => {
      const opened = await tap(bot(), chatOf(bia), bia, 'atendimento_duvida');
      assert.match(texts(opened), /criado com sucesso/);
      assert.match(texts(await say(bot(), chatOf(bia), bia, 'alguém aí?')), /Mensagem enviada/);
      const ticket = await bot().runtime.findTicket({ userId: bia.id });
      const { rows } = await pool.query('SELECT text FROM community.tb_ticket_message WHERE fk_id_ticket = $1', [ticket.id]);
      assert.deepEqual(rows, [{ text: 'alguém aí?' }]);
      await bot().runtime.updateTicket(ticket.id, { status: 'closed' });
    });

    it('responde extras cadastrados', async () => {
      await bot().runtime.saveExtra(`regra${run}`, { text: 'Leia as regras', mediaType: null, telegramFileId: null });
      assert.match(texts(await say(bot(), group, ana, `#regra${run}`)), /Leia as regras/);
      assert.match(texts(await say(bot(), group, ana, `#bomdia gente, #REGRA${run}`)), /Leia as regras/, 'outra hashtag antes do atalho');
      assert.match(texts(await say(bot(), group, owner, '/extralist')), new RegExp(`regra${run}`));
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
      const revokedLinks = (calls) => calls.filter((call) => call.method === 'revokeChatInviteLink').map((call) => call.payload.invite_link);
      harness.telegram.inviteLink = 'https://t.me/+primeiro';
      assert.deepEqual(revokedLinks(await tap(bot(), staff, owner, `create_link_${ticket.id}`, { text: 'Ticket' })), []);
      harness.telegram.inviteLink = 'https://t.me/+segundo';
      harness.telegram.failures.push({ method: 'revokeChatInviteLink', code: 400, description: 'Bad Request: not enough rights' });
      assert.deepEqual(revokedLinks(await tap(bot(), staff, owner, `create_link_${ticket.id}`, { text: 'Ticket' })), ['https://t.me/+primeiro'], 'o novo link derruba o anterior');
      harness.telegram.inviteLink = undefined;
      const linked = await tap(bot(), staff, owner, `create_link_${ticket.id}`, { text: 'Ticket' });
      assert.deepEqual(revokedLinks(linked), ['https://t.me/+primeiro', 'https://t.me/+segundo'], 'o que falhou é tentado de novo');
      assert.match(textOf(linked.find((call) => call.payload.chat_id === ana.id)), /t\.me\/\+teste/);
      assert.match(texts(await tap(bot(), staff, owner, `close_ticket_${ticket.id}`, { text: 'Ticket' })), /Atendimento encerrado/);
      assert.equal(await bot().runtime.findTicket({ userId: ana.id }), null);
    });

    it('responde aos comandos mantidos e ignora comandos admin removidos', async () => {
      const commands = ['/help', '/myid', '/livre', '/listtopics', '/divulgar', '/parceiro', '/link', '/tag', '/fecharticket', '/ban', '/unban', '/mute', '/unmute', '/warn'];
      for (const command of commands) {
        assert.ok((await say(bot(), chatOf(owner), owner, command)).length + (await say(bot(), group, owner, command)).length, command);
      }
      for (const removed of ['/config', '/logoi', '/rgatendimento', '/addpartner', '/blacklist', '/registergroup']) {
        assert.equal((await say(bot(), chatOf(owner), owner, removed)).length, 0, removed);
      }
    });
  });

  describe('divulgação e votação do Clubinho', () => {
    const bot = () => bots.guardaoi;
    const [elite, ...voters] = [20, 21, 22, 23, 24].map((offset) => person(offset, `Assinante ${offset}`));
    const target = person(30, 'Alvo');
    const news = { id: group.id - 5, type: 'channel', title: `Notícias ${run}` };
    const photo = (caption, tag) => ({
      photo: [{ file_id: 'pequena' }, { file_id: 'grande' }], caption,
      caption_entities: [{ type: 'bold', offset: 0, length: 3 }, { type: 'hashtag', offset: caption.indexOf(tag), length: tag.length }] });
    const used = async (user) => (await bot().runtime.clubRights(user.id));
    const only = (calls, method) => calls.filter((call) => call.method === method);
    const withPlan = (user, code) => pool.query(
      `UPDATE economy.tb_subscription SET fk_id_plan_version = (
         SELECT v.id_plan_version FROM economy.tb_club_plan_version v JOIN economy.tb_club_plan p ON p.id_plan = v.fk_id_plan WHERE p.code = $2 ORDER BY v.id_plan_version DESC LIMIT 1)
       WHERE fk_id_user = (SELECT fk_id_user FROM iam.tb_user_identity WHERE provider = 'telegram' AND provider_user_id = $1)`, [String(user.id), code]);
    const restricted = (fields) => ({ status: 'restricted', is_member: true, until_date: 0, user: target, can_send_messages: true, ...fields });
    const setMember = (chat, user, member) => harness.telegram.members.set(`${chat.id}:${user.id}`, member);
    const settle = async () => {
      harness.takeCalls();
      await require('../dist/bots/guardaoi/ban-votes.js').settleBanVotes(bot().bot.telegram, bot().runtime);
      return harness.takeCalls();
    };
    const openVote = async (author = elite) => {
      await pool.query(`UPDATE community.tb_ban_vote SET closed_at = closed_at - INTERVAL '1 day', created_at = created_at - INTERVAL '2 days'`);
      const calls = await say(bot(), group, author, '/ban', reply(target, { text: 'mensagem ruim' }));
      const { rows: [vote] } = await pool.query(`SELECT id_vote AS id, status FROM community.tb_ban_vote ORDER BY created_at DESC LIMIT 1`);
      return { calls, id: vote?.id, status: vote?.status };
    };
    const voteRow = async (id) => (await pool.query('SELECT status, restriction_active AS restricted FROM community.tb_ban_vote WHERE id_vote = $1', [id])).rows[0];

    before(async () => {
      await bots.sorteio.runtime.context({ id: target.id, firstName: 'Alvo' });
      for (const user of [elite, ...voters]) {
        await bots.sorteio.runtime.registerPayment({ user: { id: user.id, firstName: user.first_name }, requestedBy: owner.id, months: 2, amount: 6, receiptFileId: `r${user.id}`, receiptUniqueId: `r${user.id}` });
      }
      await withPlan(elite, 'elite');
      await pool.query('UPDATE community.tb_comunidade SET is_official = TRUE WHERE platform_id = $1', [group.id]);
      for (const chat of [vip, news]) await bot().runtime.registerCommunity({ id: chat.id, type: chat.type, title: chat.title, isForum: chat === vip });
      await pool.query('UPDATE community.tb_comunidade SET is_forum = TRUE, is_vip = TRUE WHERE platform_id = $1', [vip.id]);
    });

    it('fixa a foto com hashtag inteira e conta uma unidade', async () => {
      assert.equal(only(await say(bot(), group, elite, undefined, photo('Bem #divertido', '#divertido')), 'pinChatMessage').length, 0);
      const update = harness.message(group, elite, photo('Canal novo #Divulgação #pub', '#Divulgação'));
      const calls = await deliver(bot(), update);
      assert.equal(only(calls, 'pinChatMessage')[0].payload.message_id, update.message.message_id);
      assert.match(texts(calls), /Restam <b>2 de 3/);
      // A resposta vai para o privado de quem divulgou, não para o grupo.
      const answer = only(calls, 'sendMessage').find((call) => /Restam/.test(call.payload.text));
      assert.equal(String(answer.payload.chat_id), String(elite.id));
      // O mesmo update de novo não fixa nem gasta outra vez.
      assert.equal(only(await deliver(bot(), update), 'pinChatMessage').length, 0);
      assert.equal((await used(elite)).group.used, 1);
      const video = { video: { file_id: 'v' }, caption: 'Veja #div', caption_entities: [{ type: 'hashtag', offset: 5, length: 4 }] };
      assert.match(texts(await say(bot(), group, elite, undefined, video)), /foto com legenda/);
    });

    it('não gasta o saldo quando o Telegram recusa fixar e retoma quando não responde', async () => {
      harness.telegram.failures.push({ method: 'pinChatMessage', code: 400, description: 'Bad Request: not enough rights' });
      assert.match(texts(await say(bot(), group, elite, undefined, photo('A #div', '#div'))), /não foi gasto/);
      assert.deepEqual([(await used(elite)).group.used, (await used(elite)).group.available], [1, 2]);
      for (let attempt = 0; attempt < 3; attempt++) harness.telegram.failures.push({ method: 'pinChatMessage', code: 500, description: 'Internal' });
      await say(bot(), group, elite, undefined, photo('B #div', '#div'));
      harness.telegram.failures.length = 0;
      assert.equal((await used(elite)).group.available, 1);
      await pool.query(`UPDATE economy.tb_promotion SET updated_at = updated_at - INTERVAL '10 minutes'`);
      harness.takeCalls();
      await require('../dist/bots/guardaoi/promotions.js').settlePromotions(bot().bot.telegram, bot().runtime);
      assert.equal(only(harness.takeCalls(), 'pinChatMessage').length, 1);
      assert.equal((await used(elite)).group.used, 2);
    });

    it('explica a quem não tem assinatura ou plano', async () => {
      assert.match(texts(await say(bot(), group, bia, undefined, photo('C #div', '#div'))), /assinatura ativa/);
      assert.match(texts(await say(bot(), group, voters[0], undefined, photo('D #div', '#div'))), /não inclui/);
      assert.match(texts(await say(bot(), chatOf(elite), elite, '/divulgar')), /1 de 3/);
      assert.match(texts(await say(bots.sorteio, chatOf(elite), elite, '/plano')), /Seu plano: Elite[\s\S]*1 de 3/);
    });

    it('publica no canal só depois de um administrador aprovar, uma única vez', async () => {
      await withPlan(elite, 'surreal');
      const ask = () => say(bot(), chatOf(elite), elite, undefined, photo('Meu canal #div', '#div'));
      assert.match(texts(await ask()), /ainda não está configurada/);
      await bot().runtime.saveChannel('ticket:divulgacao', staff.id, 9);
      await bot().runtime.saveChannel('noticias', news.id);
      const asked = await ask();
      const card = asked.find((call) => call.payload.reply_markup && call.payload.chat_id === staff.id);
      assert.equal(card.payload.message_thread_id, 9);
      const [approve, refuse] = card.payload.reply_markup.inline_keyboard[0].map((item) => item.callback_data);
      assert.match(texts(await tap(bot(), staff, bia, approve)), /permissão/);

      // O canal recusa: volta à análise sem gastar o saldo.
      harness.telegram.failures.push({ method: 'sendPhoto', code: 403, description: 'Forbidden: bot is not a member' });
      assert.match(texts(await tap(bot(), staff, owner, approve)), /recusou a publicação/);
      assert.equal((await used(elite)).channel.used, 0);

      const published = await tap(bot(), staff, owner, approve);
      const [sent] = only(published, 'sendPhoto');
      assert.deepEqual([sent.payload.chat_id, sent.payload.photo, sent.payload.caption, sent.payload.caption_entities[0].type], [news.id, 'grande', 'Meu canal #div', 'bold']);
      assert.match(textOf(published.find((call) => call.payload.chat_id === elite.id)), /foi publicada/);
      assert.equal(only(await tap(bot(), staff, owner, approve), 'sendPhoto').length, 0);
      assert.ok(!(await tap(bot(), staff, owner, refuse.replace('pr_no', 'pr_r0'))).some((call) => call.payload.chat_id === elite.id));
      assert.match(texts(await ask()), /já usou/);
    });

    it('recusa com motivo, devolve o saldo e abre o atendimento', async () => {
      await pool.query('DELETE FROM economy.tb_promotion');
      const card = (await say(bot(), chatOf(elite), elite, undefined, photo('Outro #div', '#div'))).find((call) => call.payload.reply_markup);
      const id = card.payload.reply_markup.inline_keyboard[0][0].callback_data.slice('pr_ok_'.length);
      const [menu] = await tap(bot(), staff, owner, `pr_no_${id}`);
      assert.ok(menu.payload.reply_markup.inline_keyboard.length > 2);
      const refused = await tap(bot(), staff, owner, `pr_r0_${id}`);
      assert.match(textOf(refused.find((call) => call.payload.chat_id === elite.id)), /não foi aprovada[\s\S]*fora das regras/);
      assert.equal((await used(elite)).channel.available, 1);
      assert.ok(await bot().runtime.findTicket({ userId: elite.id }));
      // Com um atendimento aberto, a próxima foto pede confirmação em vez de furar a conversa.
      const [question] = await say(bot(), chatOf(elite), elite, undefined, photo('De novo #div', '#div'));
      assert.deepEqual(question.payload.reply_markup.inline_keyboard.flat().map((item) => item.callback_data), ['pr_ask', 'pr_relay']);
    });

    it('a votação só existe onde foi ligada e protege a equipe', async () => {
      assert.match(texts(await say(bot(), group, elite, '/ban', reply(target))), /ACESSO NEGADO/);
      await bot().runtime.updateCommunity(group.id, { config: { banVote: { status: true, minutes: 10, votes: 3 } } });
      await bot().runtime.saveChannel('log:votacao', staff.id, 5);
      await harness.store.clear();
      assert.match(texts(await say(bot(), group, bia, '/ban', reply(target))), /ACESSO NEGADO/);
      assert.match(texts(await say(bot(), group, elite, '/ban')), /responda com/);
      setMember(group, target, { status: 'administrator', can_delete_messages: true, user: target });
      const refused = await say(bot(), group, elite, '/ban', reply(target));
      assert.match(texts(refused), /administradores/);
      assert.equal(only(refused, 'restrictChatMember').length, 0);
      assert.equal(only(refused, 'createForumTopic').length, 1, 'o primeiro pedido prepara o tópico das votações');
      harness.telegram.members.delete(`${group.id}:${target.id}`);
      assert.equal((await pool.query('SELECT 1 FROM community.tb_ban_vote')).rowCount, 0);
    });

    it('silenciar um assinante vale em todos os grupos menos o Clubinho, tira o cargo e suspende os benefícios', async () => {
      const [, , , member] = voters;
      setMember(group, member, { status: 'administrator', can_be_edited: true, can_invite_users: true, custom_title: 'clubinho', user: member });
      const muted = await say(bot(), group, owner, '/mute 2h flood', reply(member));
      const order = muted.filter((call) => ['promoteChatMember', 'restrictChatMember'].includes(call.method) && call.payload.chat_id === group.id).map((call) => call.method);
      assert.deepEqual(order, ['promoteChatMember', 'restrictChatMember']);
      assert.ok(!only(muted, 'restrictChatMember').some((call) => call.payload.chat_id === vip.id));
      assert.match(texts(muted), /benefícios estão suspensos/);
      assert.match(textOf(muted.find((call) => call.payload.chat_id === member.id)), /atendimento/);
      assert.deepEqual([(await used(member)).isSuspended, (await used(member)).benefits.votarBan], [true, false]);
      assert.match(texts(await say(bots.sorteio, chatOf(member), member, '/assinatura')), /suspensos/);
      setMember(group, member, { status: 'member', user: member });
      const back = await say(bot(), group, owner, `/unmute ${member.id}`);
      assert.ok(only(back, 'promoteChatMember').some((call) => call.payload.chat_id === group.id && call.payload.can_invite_users), 'recupera o cargo');
      assert.equal((await used(member)).isSuspended, false);
      harness.telegram.members.delete(`${group.id}:${member.id}`);
    });

    it('denúncia entre dois assinantes silencia os dois e manda para o atendimento', async () => {
      const [, , other, member] = voters;
      const calls = await say(bot(), group, other, '/ban', reply(member, { text: 'briga' }));
      const silenced = only(calls, 'restrictChatMember').filter((call) => call.payload.chat_id === group.id).map((call) => call.payload.user_id);
      assert.deepEqual(silenced.sort(), [other.id, member.id].sort());
      for (const user of [other, member]) assert.match(textOf(calls.find((call) => call.payload.chat_id === user.id)), /atendimento/);
      assert.match(texts(calls), /a denúncia vai para a equipe/);
      assert.equal((await pool.query('SELECT 1 FROM community.tb_ban_vote')).rowCount, 0);
      for (const user of [other, member]) await say(bot(), group, owner, `/unmute ${user.id}`);
      assert.equal((await used(other)).isSuspended, false);
    });

    it('usa o mesmo tópico, silencia, avisa no privado e bane com o pedido mais três votos', async () => {
      harness.telegram.failures.push({ method: 'sendMessage', code: 403, description: 'Forbidden: bot was blocked by the user' });
      const { calls, id } = await openVote();
      assert.equal(only(calls, 'createForumTopic').length, 0);
      assert.equal((await bot().runtime.channel('clube:votacao')).chatId, vip.id);
      // A primeira publicação falhou: nada fica aberto nem silenciado.
      assert.deepEqual(await voteRow(id), { status: 'cancelled', restricted: false });
      assert.equal(only(calls, 'restrictChatMember').length, 1, 'só o silêncio: a pessoa aparece como membro comum, sem restrição a desfazer');

      const second = await openVote();
      assert.equal(only(second.calls, 'createForumTopic').length, 0);
      const [muted] = only(second.calls, 'restrictChatMember');
      assert.ok(!muted.payload.permissions.can_send_messages && muted.payload.until_date * 1000 > Date.now() + 600_000);
      const privates = only(second.calls, 'sendMessage').filter((call) => call.payload.chat_id > 0).map((call) => call.payload.chat_id);
      assert.ok(voters.every((user) => privates.includes(user.id)) && !privates.includes(elite.id) && !privates.includes(target.id));
      // Enquanto a votação corre, /livre e sair e voltar não soltam a pessoa.
      assert.equal(only(await say(bot(), group, target, '/livre'), 'restrictChatMember').length, 0);
      assert.equal(only(await deliver(bot(), harness.message(group, target, { new_chat_members: [target] })), 'restrictChatMember').length, 0);

      const vote = (user, chat = vip) => tap(bot(), chat, user, `vb_yes_${second.id}`);
      assert.match(texts(await vote(elite)), /já conta/);
      assert.match(texts(await vote(bia)), /assinatura ativa/);
      setMember(vip, voters[0], { status: 'left', user: voters[0] });
      assert.match(texts(await vote(voters[0])), /grupo do Clubinho/);
      harness.telegram.members.delete(`${vip.id}:${voters[0].id}`);
      await vote(voters[0], chatOf(voters[0]));
      assert.match(texts(await vote(voters[0])), /já votou/);
      assert.equal(only(await vote(voters[1]), 'banChatMember').length, 0);
      const last = await vote(voters[2]);
      assert.deepEqual(only(last, 'banChatMember').map((call) => [call.payload.chat_id, call.payload.user_id, call.payload.until_date]), [[group.id, target.id, undefined]]);
      assert.match(texts(last), /banido por votação[\s\S]*\/atendimento/);
      assert.match(texts(last), /Pedido por:.*Assinante 20[\s\S]*Aprovaram:.*Assinante 21.*Assinante 22.*Assinante 23/);
      assert.equal((await voteRow(second.id)).status, 'approved');
      assert.equal(only(await vote(voters[3]), 'banChatMember').length, 0);
      await say(bot(), group, owner, `/unban ${target.id}`);
    });

    it('o veto de um administrador devolve a restrição que a pessoa já tinha', async () => {
      setMember(group, target, restricted({ can_send_photos: false, can_send_polls: true }));
      const { id } = await openVote();
      assert.match(texts(await tap(bot(), vip, voters[0], `vb_veto_${id}_${group.id}`)), /permissão/);
      const calls = await tap(bot(), vip, owner, `vb_veto_${id}_${group.id}`);
      const [back] = only(calls, 'restrictChatMember');
      assert.deepEqual([back.payload.permissions.can_send_messages, back.payload.permissions.can_send_photos, back.payload.permissions.can_send_polls], [true, false, true]);
      assert.deepEqual(await voteRow(id), { status: 'vetoed', restricted: false });
    });

    it('não solta quem já estava mudo', async () => {
      setMember(group, target, restricted({ can_send_messages: false }));
      const { calls, id } = await openVote();
      assert.equal(only(calls, 'restrictChatMember').length, 0);
      assert.equal(only(await tap(bot(), vip, owner, `vb_veto_${id}_${group.id}`), 'restrictChatMember').length, 0);
    });

    it('recria o tópico apagado e encerra pelo prazo mesmo depois de um reinício', async () => {
      setMember(group, target, restricted({}));
      harness.telegram.failures.push({ method: 'sendMessage', code: 400, description: 'Bad Request: message thread not found' });
      const { calls, id } = await openVote();
      assert.equal(only(calls, 'createForumTopic').length, 1);
      assert.equal((await voteRow(id)).status, 'open');
      assert.equal((await settle()).length, 0);
      await pool.query(`UPDATE community.tb_ban_vote SET expires_at = NOW() - INTERVAL '1 second' WHERE id_vote = $1`, [id]);
      const ended = await settle();
      assert.ok(only(ended, 'restrictChatMember')[0].payload.permissions.can_send_messages);
      assert.match(texts(ended), /sem banimento/);
      assert.deepEqual(await voteRow(id), { status: 'expired', restricted: false });
      assert.equal((await settle()).length, 0);
    });

    it('responder às boas-vindas do bot aponta para quem entrou', async () => {
      const newcomer = person(50, 'Robozinho');
      const joined = await deliver(bot(), harness.message(group, newcomer, { new_chat_members: [newcomer] }));
      assert.ok(joined.some((call) => call.payload.chat_id === group.id && /Robozinho/.test(textOf(call))));
      const welcome = { reply_to_message: { message_id: harness.telegram.lastMessageId, date: 1, chat: group, from: { id: 1, is_bot: true, first_name: 'Bot' }, text: 'Olá' } };
      // O log das boas-vindas pode ter saído depois: o registro diz qual mensagem é a do grupo.
      const key = [...harness.store.keys()].find((item) => item.startsWith(`fnbr:welcome-of:${group.id}:`) && harness.store.get(item).includes(String(newcomer.id)));
      welcome.reply_to_message.message_id = Number(key.split(':').at(-1));
      await pool.query(`UPDATE community.tb_ban_vote SET closed_at = closed_at - INTERVAL '1 day', created_at = created_at - INTERVAL '2 days'`);
      const calls = await say(bot(), group, elite, '/ban', welcome);
      assert.match(texts(calls), /Votação de banimento[\s\S]*Robozinho[\s\S]*boas-vindas/);
      assert.equal(only(calls, 'restrictChatMember')[0].payload.user_id, newcomer.id);
      const { rows: [vote] } = await pool.query(`SELECT id_vote AS id FROM community.tb_ban_vote WHERE status = 'open'`);
      await tap(bot(), vip, owner, `vb_veto_${vote.id}_${group.id}`);
      // Outra mensagem do bot continua recusada, e o Super Admin também bane pelas boas-vindas.
      const other = { reply_to_message: { ...welcome.reply_to_message, message_id: 5 } };
      assert.match(texts(await say(bot(), group, elite, '/ban', other)), /Não é possível votar contra bots/);
      assert.deepEqual(only(await say(bot(), group, owner, '/ban', welcome), 'banChatMember').map((call) => call.payload.user_id), [newcomer.id]);
    });

    describe('chamado aos administradores', () => {
      const accused = person(60, 'Acusado');
      const offense = () => reply(accused, { text: 'propaganda' });
      const clear = () => pool.query(`UPDATE community.tb_ban_vote SET closed_at = COALESCE(closed_at, NOW()) - INTERVAL '1 day', created_at = created_at - INTERVAL '2 days',
        status = CASE WHEN status IN ('opening', 'open') THEN 'cancelled' ELSE status END`);
      const buttonsOf = (calls) => {
        const [edited] = only(calls, 'editMessageReplyMarkup').filter((call) => call.payload.chat_id === group.id);
        return edited.payload.reply_markup.inline_keyboard.at(-1);
      };
      const call = async (text = '/adm', from = bia) => { await clear(); return say(bot(), group, from, text, offense()); };
      before(async () => {
        const rules = { id: group.id - 9, type: 'channel', title: `Regras ${run}` };
        await bot().runtime.registerCommunity(rules);
        await bot().runtime.saveChannel('rules', rules.id);
        harness.store.set(`fnbr:rules-channel:${rules.id}`, JSON.stringify({ chatId: rules.id, label: '@regras', url: 'https://t.me/regras' }));
        await bot().runtime.saveExtra('adm', { text: '@um @dois', mediaType: null, telegramFileId: null });
      });

      it('as quatro formas dão o mesmo texto, com os botões, e avisam o Clubinho sem punir ninguém', async () => {
        for (const text of ['#adm', '#admin', '/adm', '/admin']) {
          const calls = await call(text);
          const answer = only(calls, 'sendMessage').find((item) => item.payload.chat_id === group.id);
          assert.equal(answer.payload.text, '@um @dois', text);
          assert.deepEqual(answer.payload.reply_markup.inline_keyboard.flat().map((item) => item.text), ['🚫 Banir', '✖️ Cancelar'], text);
          const report = only(calls, 'sendMessage').find((item) => item.payload.chat_id === vip.id);
          assert.match(report.payload.text, /Bia[\s\S]*chamou a equipe[\s\S]*Ninguém pediu uma votação[\s\S]*Acusado[\s\S]*Ver a mensagem denunciada[\s\S]*t\.me\/regras[\s\S]*use o botão para votar/, text);
          assert.equal(only(calls, 'restrictChatMember').length, 0);
          assert.ok(!only(calls, 'sendMessage').some((item) => item.payload.chat_id > 0), 'sem mensagens no privado');
        }
      });

      it('sem uma pessoa apontada, ou contra a equipe, fica só o texto', async () => {
        for (const fields of [{}, reply(owner), reply(bia)]) {
          if (fields.reply_to_message?.from === owner) setMember(group, owner, { status: 'administrator', can_delete_messages: true, user: owner });
          const calls = await say(bot(), group, bia, '/adm', fields);
          assert.deepEqual(calls.filter((item) => item.method === 'sendMessage').map((item) => [item.payload.chat_id, item.payload.text, item.payload.reply_markup]), [[group.id, '@um @dois', undefined]]);
        }
        harness.telegram.members.delete(`${group.id}:${owner.id}`);
      });

      it('só o Super Admin bane pelo botão, e a conferência é encerrada', async () => {
        const [ban] = buttonsOf(await call());
        for (const user of [bia, elite]) assert.equal(only(await tap(bot(), group, user, ban.callback_data), 'banChatMember').length, 0);
        const calls = await tap(bot(), group, owner, ban.callback_data);
        assert.deepEqual(only(calls, 'banChatMember').map((item) => item.payload.user_id), [accused.id]);
        assert.match(texts(calls), /A equipe já baniu a pessoa/);
        assert.doesNotMatch(texts(calls), /sem banimento/);
        await say(bot(), group, owner, `/unban ${accused.id}`);
      });

      it('cancela quem chamou ou a equipe, e depois do primeiro voto só a equipe', async () => {
        const [, cancel] = buttonsOf(await call());
        assert.match(texts(await tap(bot(), group, elite, cancel.callback_data)), /Só a equipe/);
        const calls = await tap(bot(), group, bia, cancel.callback_data);
        assert.equal(only(calls, 'deleteMessage').length, 1);
        assert.match(texts(calls), /Quem fez o chamado cancelou/);

        const [, second] = buttonsOf(await call());
        await tap(bot(), vip, voters[0], `vb_yes_${second.callback_data.split('_').at(-1)}`);
        const refused = await tap(bot(), group, bia, second.callback_data);
        assert.match(texts(refused), /já começou a votar/);
        assert.equal(only(refused, 'deleteMessage').length, 0);
        assert.match(texts(await tap(bot(), group, owner, second.callback_data)), /Encerrado pela equipe/);
      });

      it('o Clubinho bane com três votos', async () => {
        const [ban] = buttonsOf(await call());
        const id = ban.callback_data.split('_').at(-1);
        let last;
        for (const user of voters.slice(0, 3)) last = await tap(bot(), vip, user, `vb_yes_${id}`);
        assert.deepEqual(only(last, 'banChatMember').map((item) => item.payload.user_id), [accused.id]);
        assert.match(texts(last), /votação do Clubinho \(3 votos\)/);
        await say(bot(), group, owner, `/unban ${accused.id}`);
        await pool.query(`DELETE FROM bot_engine.tb_bot_channel WHERE purpose = 'rules'`);
        harness.store.clear();
      });
    });

    it('em grupo com tópicos dá só a tag, e no grupo de logs retira o cargo de quem não é Super Admin', async () => {
      const { syncClubMember, syncAllClub } = require('../dist/core/telegram/clubTitle.js');
      const forum = async (value) => { await pool.query('UPDATE community.tb_comunidade SET is_forum = $2 WHERE platform_id = $1', [group.id, value]); harness.store.clear(); };
      const titled = (user) => ({ status: 'administrator', can_be_edited: true, can_invite_users: true, custom_title: 'clubinho', user });
      await forum(true);
      setMember(group, elite, titled(elite));
      harness.takeCalls();
      await syncClubMember(elite.id);
      const here = harness.takeCalls().filter((call) => call.payload.chat_id === group.id);
      assert.deepEqual(only(here, 'promoteChatMember').map((call) => call.payload.can_invite_users), [false], 'perde o cargo antigo');
      assert.deepEqual(only(here, 'setChatMemberTag').map((call) => [call.payload.user_id, call.payload.tag]), [[elite.id, 'clubinho']]);
      setMember(group, elite, { status: 'member', tag: 'clubinho', user: elite });
      await syncClubMember(elite.id);
      assert.ok(!harness.takeCalls().some((call) => call.payload.chat_id === group.id && call.method !== 'getChatMember'), 'a tag certa não é refeita');

      // Quem não assina perde a tag, com ou sem tópicos. A que a própria pessoa escolheu fica.
      const { removeClubAccess } = require('../dist/core/telegram/clubTitle.js');
      const former = person(77, 'Ex');
      const removal = async (tag) => {
        setMember(group, former, { status: 'member', tag, user: former });
        const result = await removeClubAccess(former.id);
        return { result, tags: only(harness.takeCalls(), 'setChatMemberTag').filter((call) => call.payload.chat_id === group.id).map((call) => call.payload.tag) };
      };
      for (const isForum of [true, false]) {
        await forum(isForum);
        assert.deepEqual((await removal('Clubinho')).tags, [''], `tópicos: ${isForum}`);
        assert.deepEqual((await removal('Rei do gado')).tags, []);
      }
      // A recusa não trava o fim da assinatura, mas aparece.
      harness.telegram.failures.push({ method: 'setChatMemberTag', code: 400, description: 'Bad Request: not enough rights' });
      const { result } = await removal('clubinho');
      assert.deepEqual([result.kept, result.failed], [[group.title], []]);
      await forum(false);

      await bot().runtime.saveChannel('log', staff.id);
      for (const user of [elite, owner]) setMember(staff, user, titled(user));
      harness.telegram.admins = [titled(elite), titled(owner), { ...titled(voters[0]), can_delete_messages: true }];
      harness.takeCalls();
      await syncAllClub();
      const demoted = only(harness.takeCalls(), 'promoteChatMember').filter((call) => call.payload.chat_id === staff.id);
      assert.deepEqual([...new Set(demoted.map((call) => `${call.payload.user_id}:${call.payload.can_invite_users}`))], [`${elite.id}:false`]);
      harness.telegram.admins = [];
      harness.telegram.members.clear();
    });

    it('não anuncia banimento recusado e retoma os votos que o Telegram não confirmou', async () => {
      setMember(group, target, { status: 'member', user: target });
      const { id } = await openVote();
      for (const user of voters.slice(0, 2)) await tap(bot(), vip, user, `vb_yes_${id}`);
      await bot().runtime.voteForBan(id, { id: voters[2].id, firstName: 'C' });
      harness.telegram.failures.push({ method: 'banChatMember', code: 400, description: 'Bad Request: not enough rights' });
      setMember(group, target, restricted({ can_send_messages: false }));
      const calls = await settle();
      assert.equal((await voteRow(id)).status, 'failed');
      assert.doesNotMatch(texts(calls), /foi banido por votação/);
      assert.ok(only(calls, 'restrictChatMember')[0].payload.permissions.can_send_messages, 'o silêncio da votação é desfeito');
      assert.deepEqual((await bot().runtime.moderationStatus(target.id)).actions, []);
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
         WHERE c.platform_id = $1 AND m.fk_id_bot = 'guardaoi' AND k.command_trigger = '/atendimento'
         ON CONFLICT ON CONSTRAINT uk_group_policy DO UPDATE SET block_message = EXCLUDED.block_message`, [group.id, text]);
      await policy('Use no grupo <b>oficial</b>.');
      assert.equal(texts(await say(bots.guardaoi, group, ana, '/atendimento')), 'Use no grupo <b>oficial</b>.');
      assert.equal((await say(bots.guardaoi, group, ana, '/atendimento')).length, 0, 'não repete o aviso em seguida');
      await policy(null);
      assert.equal((await say(bots.guardaoi, group, bia, '/atendimento')).length, 0);
      assert.doesNotMatch(texts(await say(bots.guardaoi, group, ana, '/help')), /atendimento/);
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

    it('avisam no privado, com o convite do Clubinho, quem teve o pagamento registrado no painel', async () => {
      const lia = person(70, 'Lia');
      await bots.sorteio.runtime.registerPayment({ user: { id: lia.id, firstName: 'Lia' }, requestedBy: owner.id, months: 1, amount: 3, receiptFileId: `l${run}`, receiptUniqueId: `l${run}` });
      harness.telegram.members.set(`${vip.id}:${lia.id}`, { status: 'left', user: lia });
      const sentTo = async (body) => {
        harness.takeCalls();
        assert.equal((await post('/internal/subscriptions/apply', { telegramUserId: lia.id, ...body })).statusCode, 200);
        await new Promise((resolve) => setTimeout(resolve, 500));
        return harness.takeCalls().filter((call) => call.method === 'sendMessage' && call.payload.chat_id === lia.id);
      };
      assert.equal((await sentTo({})).length, 0, 'trocar o título não gera aviso');
      const [notice] = await sentTo({ notify: true });
      assert.match(textOf(notice), /confirmada[\s\S]*Restam:<\/b> 30 dias[\s\S]*convite/);
      assert.equal(notice.payload.reply_markup.inline_keyboard[0][0].url, 'https://t.me/+teste');
    });

    it('testam o destino com o mesmo bot que publica o log, e dizem por que falhou', async () => {
      for (const id of ['fortcards', 'guardaoi']) await bots[id].runtime.saveChannel('log', staff.id);
      const test = async (id, purpose) => {
        harness.takeCalls();
        const response = await post(`/internal/bots/${id}/log-test`, { purpose });
        return { status: response.statusCode, message: response.json().message, senders: harness.takeCalls().map((call) => call.sender) };
      };
      assert.deepEqual((await test('fortcards', 'log')).senders, ['2'], 'o FortCards só tem erros, e eles saem pelo registrador');
      assert.deepEqual((await test('guardaoi', 'log')).senders, ['1']);
      assert.deepEqual((await test('guardaoi', 'log:erro')).senders, ['2']);
      assert.deepEqual((await test('guardaoi', 'log:deploy')).senders, ['2'], 'o deploy.sh também envia pelo registrador');
      harness.telegram.failures.push({ method: 'sendMessage', code: 400, description: 'Bad Request: chat not found' });
      const refused = await test('fortcards', 'log:erro');
      assert.deepEqual([refused.status, /registrador.*não está nesse grupo/.test(refused.message)], [502, true]);
      assert.equal((await test('fortcards', 'trocas')).status, 409);
      const audited = await post('/internal/bots/guardaoi/log', { kind: 'auditoria', html: '<b>Alterou o comando</b>' });
      assert.deepEqual([audited.json(), harness.takeCalls().map(textOf)], [{ delivered: true }, ['<b>Alterou o comando</b>']]);
      await pool.query(`DELETE FROM bot_engine.tb_bot_channel WHERE purpose = 'log'`);
      harness.store.clear();
    });

    it('revogam os links do atendimento e separam os que falharam', async () => {
      harness.telegram.failures.push({ method: 'revokeChatInviteLink', code: 400, description: 'Bad Request: INVITE_HASH_EXPIRED' }, { method: 'revokeChatInviteLink', code: 400, description: 'Bad Request: not enough rights' });
      const invites = ['a', 'b', 'c'].map((name) => ({ chatId: staff.id, link: `https://t.me/+${name}` }));
      const { revoked, error } = (await post('/internal/tickets/revoke-invites', { botId: 'guardaoi', invites })).json();
      assert.deepEqual(revoked, ['https://t.me/+a', 'https://t.me/+c']);
      assert.match(error, /not enough rights/);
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

  describe('fortcards', () => {
    const bot = () => bots.fortcards;
    const markupOf = (calls) => {
      const markup = calls.map((call) => call.payload.reply_markup).find(Boolean);
      return typeof markup === 'string' ? JSON.parse(markup) : markup;
    };

    it('responde a todo comando no privado e avisa a si mesmo, não ao FortMe', async () => {
      const { rows } = await pool.query(`SELECT command_trigger FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module WHERE m.fk_id_bot = 'fortcards' AND NOT c.is_custom ORDER BY id_command`);
      assert.ok(rows.length >= 11);
      for (const { command_trigger: command } of rows) {
        const sent = await say(bot(), chatOf(owner), owner, command);
        assert.ok(sent.some((call) => call.method !== 'sendChatAction'), command);
      }
    });

    it('navega pelos botões', async () => {
      const markup = markupOf(await say(bot(), chatOf(ana), ana, '/start'));
      const button = markup.inline_keyboard.flat().find((item) => item.callback_data);
      assert.match(button.callback_data, /^fc_/);
      const answers = await tap(bot(), chatOf(ana), ana, button.callback_data, { text: 'menu', from: { id: 1, is_bot: true } });
      assert.ok(answers.length);
    });

    it('o link de um pedido em aberto chega pelo /start', async () => {
      assert.match(texts(await say(bot(), chatOf(ana), ana, `/start t_${require('node:crypto').randomUUID()}`)), /troca não existe mais/);
    });

    it('ignora comandos que não existem', async () => {
      assert.equal((await say(bot(), group, ana, '/naoexiste')).length, 0);
    });
  });

  describe('comandos em comum', () => {
    const sent = (calls) => calls.filter((call) => call.method.startsWith('send') && call.method !== 'sendChatAction');

    it('no grupo, só responde quem foi chamado pelo @, e só para quem pediu', async () => {
      for (const [bot, command] of [['sorteio', '/help'], ['guardaoi', '/start'], ['fortme', '/ajuda'], ['fortcards', '/ajuda']]) {
        assert.deepEqual(sent(await say(bots[bot], group, owner, command)), [], `${bot} ${command}`);
        const answers = sent(await say(bots[bot], group, owner, `${command}@TesteBot`));
        assert.ok(answers.length, `${bot} ${command}@`);
        for (const { payload } of answers.filter((call) => Number(call.payload.chat_id) === group.id)) assert.equal(receiverOf({ payload }), owner.id, `${bot} ${command}@`);
      }
    });

    it('no privado e nos comandos de um bot só, o @ continua dispensável', async () => {
      assert.ok(sent(await say(bots.sorteio, chatOf(owner), owner, '/help')).length);
      const [own] = sent(await say(bots.sorteio, group, owner, '/pix'));
      assert.ok(own, '/pix é só do Sorteio');
    });

    it('no grupo, o que só interessa a quem pediu é efêmero e o que é do grupo é público', async () => {
      const seen = async (bot, from, text, fields) => sent(await say(bots[bot], group, from, text, fields)).filter(({ payload }) => Number(payload.chat_id) === group.id).map(receiverOf);
      for (const { bot, from = owner, text, fields } of [
        ...['/help@TesteBot', '/pix', '/plano', '/acoes', '/regulamento', '/paguei', '/cadastro', '/comprovante', '/settag'].map((text) => ({ bot: 'sorteio', text })),
        ...['/help@TesteBot', '/commands', '/myid', '/livre', '/atendimento', '/divulgar', '/extralist', '/listtopics', '/mute', '/unban', '/fecharticket'].map((text) => ({ bot: 'guardaoi', text })),
        { bot: 'guardaoi', from: ana, text: '/mute', fields: reply(bia) },
        ...['/perfil', '/estatisticas', '/sprite', '/configsprites', '/votacao', '/x1 @alguem', '/agradecer'].map((text) => ({ bot: 'fortme', text })),
        ...['/saldo', '/album', '/sobre', '/apoie', '/paratroca', '/card', '/trocar'].map((text) => ({ bot: 'fortcards', text })),
      ]) {
        const receivers = await seen(bot, from, text, fields);
        assert.ok(receivers.length, `${bot} ${text} não respondeu`);
        assert.deepEqual([...new Set(receivers)], [from.id], `${bot} ${text}`);
      }
      const target = person(77, 'Alvo');
      for (const { bot, text, fields } of [
        { bot: 'guardaoi', text: '/warn teste', fields: reply(target) }, { bot: 'guardaoi', text: '/mute 1h teste', fields: reply(target) },
        { bot: 'guardaoi', text: '/unmute', fields: reply(target) }, { bot: 'guardaoi', text: '/adm' }, { bot: 'guardaoi', text: '/close' }, { bot: 'guardaoi', text: '/open' },
        { bot: 'fortme', text: '/x1', fields: reply(target) },
      ]) {
        const receivers = await seen(bot, owner, text, fields);
        assert.ok(receivers.length, `${bot} ${text} não respondeu`);
        assert.deepEqual([...new Set(receivers)], [undefined], `${bot} ${text}`);
      }
    });

    it('o painel troca quem vê a resposta, e as recusas continuam pessoais', async () => {
      const choose = (bot, trigger, isEphemeral) => pool.query(`UPDATE bot_engine.tb_command c SET is_ephemeral = $3 FROM bot_engine.tb_module m
        WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = $1 AND c.command_trigger = $2`, [bot, trigger, isEphemeral]);
      const seen = async (bot, from, text) => [...new Set(sent(await say(bots[bot], group, from, text)).filter(({ payload }) => Number(payload.chat_id) === group.id).map(receiverOf))];
      const cases = [['sorteio', '/pix', false], ['guardaoi', '/myid', false], ['guardaoi', '/adm', true], ['fortme', '/elementais', false], ['fortcards', '/saldo', false]];
      for (const [bot, text, isEphemeral] of cases) {
        await choose(bot, text, isEphemeral);
        assert.deepEqual(await seen(bot, owner, text), [isEphemeral ? owner.id : undefined], `${bot} ${text}`);
        await choose(bot, text, !isEphemeral);
        assert.deepEqual(await seen(bot, owner, text), [isEphemeral ? undefined : owner.id], `${bot} ${text} de volta`);
      }
      await choose('guardaoi', '/mute', false);
      assert.deepEqual(await seen('guardaoi', ana, '/mute'), [ana.id], 'recusa');
      await choose('guardaoi', '/mute', true);
    });
  });

  it('o /games envia o jogo, e o botão Jogar abre a partida daquele grupo', async () => {
    await pool.query(`UPDATE gamification.tb_game SET is_enabled = TRUE, telegram = '{"fortme":"infinito"}' WHERE code = 'infinito'`);
    await bots.fortme.runtime.registerCommunity({ id: group.id, type: group.type, title: group.title });
    await pool.query(`UPDATE bot_engine.tb_command SET is_ephemeral = FALSE WHERE command_trigger = '/games'`);
    const [sent] = await say(bots.fortme, group, ana, '/games');
    assert.deepEqual([sent.method, sent.payload.game_short_name], ['sendGame', 'infinito'], JSON.stringify(sent));
    const press = (name) => {
      const { callback_query: { data: _data, ...query }, ...update } = harness.click(group, ana, 'x');
      return deliver(bots.fortme, { ...update, callback_query: { ...query, chat_instance: '77', game_short_name: name } });
    };
    const [opened] = await press('infinito');
    assert.equal(opened.method, 'answerCallbackQuery');
    assert.match(opened.payload.url, /\/telegram\/jogo\/infinito#acesso=/);
    const [refused] = await press('outro');
    assert.ok(!refused.payload.url && refused.payload.text);
  });

  describe('métricas e auditoria', () => {
    it('conta as conversas, as entradas e as saídas do grupo, sem os comandos', async () => {
      const chat = { id: group.id - 50, type: 'supergroup', title: `Conversa ${run}` };
      const carla = person(50, 'Carla');
      await bots.guardaoi.runtime.registerCommunity({ id: chat.id, type: chat.type, title: chat.title });
      for (const text of ['oi', 'tudo bem?', `/nada${run}`]) await say(bots.guardaoi, chat, carla, text);
      const moved = (before, now) => deliver(bots.guardaoi, { update_id: harness.nextMessageId(), chat_member: { chat, from: carla, date: Math.floor(Date.now() / 1000), old_chat_member: { status: before, user: carla }, new_chat_member: { status: now, user: carla } } });
      await moved('left', 'member');
      await moved('member', 'left');
      // Parar as rotinas entrega o que ainda não foi enviado, como no desligamento.
      await Promise.all(bots.guardaoi.schedules.map((schedule) => schedule.stop()));
      const members = await pool.query('SELECT messages, spaced_messages AS spaced FROM metrics.tb_member_day WHERE chat_id = $1 AND telegram_user_id = $2', [chat.id, carla.id]);
      assert.deepEqual(members.rows, [{ messages: 2, spaced: 1 }]);
      const totals = await pool.query('SELECT SUM(messages)::int AS messages, SUM(joins)::int AS joins, SUM(leaves)::int AS leaves FROM metrics.tb_group_hour WHERE chat_id = $1', [chat.id]);
      assert.deepEqual(totals.rows, [{ messages: 2, joins: 1, leaves: 1 }]);
    });

    it('registra quem mudou algo pelos comandos', async () => {
      await say(bots.guardaoi, group, owner, '/warn teste da auditoria', reply(person(51, 'Alvo')));
      await new Promise((resolve) => { setTimeout(resolve, 500); });
      const { rows: [event] } = await pool.query(`SELECT summary, target_name AS target, actor_name AS actor, bot_id AS bot FROM audit.tb_event WHERE origin = 'bot' AND area = 'members' ORDER BY id_event DESC LIMIT 1`);
      assert.deepEqual(event, { summary: 'Aplicou uma punição pelo bot', target: 'Alvo', actor: owner.first_name, bot: 'guardaoi' });
    });
  });
});
