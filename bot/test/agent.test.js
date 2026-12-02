import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test';
process.env.SCAN_PASSES = '1'; // в этих тестах разбор фото — один вызов модели
const { loadUser } = await import('../src/store.js');
const { runAgent } = await import('../src/agent.js');
const E = await import('../src/estimate.js');

function mockGemini(responses, seen = []) {
  let i = 0;
  globalThis.fetch = async (url, opts) => {
    seen.push(JSON.parse(opts.body));
    const body = responses[i++];
    return { ok: true, json: async () => body, text: async () => '' };
  };
  return seen;
}
const fc = (name, args) => ({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name, args } }] } }] });
const say = (text) => ({ candidates: [{ content: { role: 'model', parts: [{ text }] } }] });

test('агент: вызов комбо → смета посчитана кодом, ответ без markdown', async () => {
  const seen = mockGemini([
    fc('set_estimate_info', { client: 'Иванов', address: 'Ленина 5' }),
    fc('apply_combo', {
      combo_id: 'combo_socket',
      selections: [{ param: 'material', option: 'kirpich' }, { param: 'mount', option: 'flush' }],
      inputs: [{ id: 'cable', value: 40 }, { id: 'shtroba', value: 25 }],
      multiplier: 6
    }),
    say('**Внёс** 6 точек — 599 BYN')
  ]);
  const user = loadUser(201);
  const { reply, changed } = await runAgent(201, user, { text: 'шесть розеток в кирпиче' });
  assert.equal(changed, true);
  assert.equal(reply, 'Внёс 6 точек — 599 BYN');
  const est = E.activeEstimate(user);
  assert.equal(est.client, 'Иванов');
  assert.equal(E.totals(user, est).total, 599);
  // в промпт попал прайс, а во второй запрос — результат функции с итогом
  assert.match(seen[0].systemInstruction.parts[0].text, /3\.3 \| Монтаж розеток/);
  const toolReply = seen[2].contents.at(-1).parts[0].functionResponse.response.result;
  assert.equal(toolReply.added_sum, 599);
});

test('агент: фото уходит как inlineData, а откат возвращает прежнее состояние', async () => {
  const user = loadUser(202);
  E.ensureActive(user);
  const seen = mockGemini([fc('add_item', { code: '8.8', qty: 2 }), say('Прочитал: вытяжка ×2')]);
  const { undo } = await runAgent(202, user, { images: [{ mimeType: 'image/jpeg', data: Buffer.from('x') }] });
  assert.ok(seen[0].contents.at(-1).parts.some((p) => p.inlineData?.mimeType === 'image/jpeg'));
  assert.equal(E.activeEstimate(user).quantities['8.8'], 2);
  undo();
  assert.equal(E.activeEstimate(user).quantities['8.8'], undefined);
});

test('агент: ошибка функции возвращается модели, а не роняет бота', async () => {
  const user = loadUser(203);
  const seen = mockGemini([fc('add_item', { code: '99.9', qty: 1 }), say('Такой позиции нет в прайсе. Какая цена?')]);
  const { reply, changed } = await runAgent(203, user, { text: 'добавь неведомое' });
  assert.equal(changed, false);
  assert.match(reply, /нет в прайсе/);
  assert.equal(seen[1].contents.at(-1).parts[0].functionResponse.response.result.ok, false);
});

test('агент: add_consumables вызывается с числами, а код считает гильзы', async () => {
  const user = loadUser(210);
  E.setPrice(user, '9.1', 0.4);
  E.setPrice(user, '9.2', 1);
  mockGemini([fc('add_consumables', { sockets_with_ferrules: 5, switches: 2, post_links: 1 }), say('Добавил расходники')]);
  const { changed } = await runAgent(210, user, { text: 'розеток 6, крайняя одна; выключателей 2; одна двойная рамка' });
  assert.equal(changed, true);
  const est = E.activeEstimate(user);
  assert.equal(est.quantities['9.1'], 17); // 5×3 + 2×1
  assert.equal(est.quantities['9.2'], 3);
});

test('агент: в промпте есть правила про расходники и список прайса с разделом 9', async () => {
  const user = loadUser(211);
  const seen = mockGemini([say('Какая цена гильзы?')]);
  await runAgent(211, user, { text: 'три розетки' });
  const sys = seen[0].systemInstruction.parts[0].text;
  assert.match(sys, /РАСХОДНИКИ/);
  assert.match(sys, /9\.1 \| Гильза/);
  assert.ok(seen[0].tools[0].functionDeclarations.some((t) => t.name === 'add_consumables'));
});

test('память: следующее сообщение видит прошлый вопрос бота и выполненные действия', async () => {
  const user = loadUser(220);
  mockGemini([say('Какой материал стен и скрытая или открытая проводка?')]);
  await runAgent(220, user, { text: 'шесть розеток на кухне' });
  const seen = mockGemini([say('ok')]);
  await runAgent(220, user, { text: 'Бетон, скрытая' });
  const texts = seen[0].contents.map((c) => c.parts.map((p) => p.text || '').join(''));
  assert.ok(texts.some((t) => t.includes('шесть розеток на кухне')));
  assert.ok(texts.some((t) => t.includes('Какой материал стен')));
  assert.equal(seen[0].contents.at(-1).parts[0].text, 'Бетон, скрытая');
});

test('память: сообщение, упавшее из-за сбоя, не теряется и учитывается в следующем ответе', async () => {
  const user = loadUser(221);
  globalThis.fetch = async () => ({ ok: false, status: 404, text: async () => 'model gone' });
  await assert.rejects(runAgent(221, user, { text: 'розетки 5 штук' }));
  assert.equal(user.pending.length, 1);
  const seen = mockGemini([say('Уточните материал стен')]);
  await runAgent(221, user, { text: 'бетон' });
  const last = seen[0].contents.at(-1).parts[0].text;
  assert.match(last, /розетки 5 штук/);
  assert.match(last, /бетон/);
  assert.deepEqual(user.pending, []);
});

test('память: история хранится в данных пользователя и переживает перезапуск', async () => {
  const { saveUser } = await import('../src/store.js');
  const user = loadUser(222);
  mockGemini([fc('add_item', { code: '8.8', qty: 1 }), say('Внёс вытяжку')]);
  await runAgent(222, user, { text: 'вытяжка в ванной' });
  saveUser(222);
  const fs = await import('node:fs');
  const path = await import('node:path');
  const onDisk = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'users', '222.json'), 'utf8'));
  assert.equal(onDisk.history.length, 2);
  assert.ok(onDisk.log.some((l) => l.startsWith('add_item'))); // действия — в журнале, а не в тексте реплик
  assert.doesNotMatch(onDisk.history[1].text, /служебно/);
});


test('защита: «добавил» без вызова функции → модель получает замечание и реально вносит', async () => {
  const user = loadUser(230);
  E.setPrice(user, '9.1', 1);
  const seen = mockGemini([
    say('Добавил гильзы, цена 1 BYN.'),                       // выдумка: функций не вызвано
    fc('add_consumables', { sockets_with_ferrules: 7 }),     // после замечания вызывает по-настоящему
    say('Внёс 21 гильзу.')
  ]);
  const { reply, changed } = await runAgent(230, user, { text: 'по умолчанию' });
  assert.equal(changed, true);
  assert.equal(E.activeEstimate(user).quantities['9.1'], 21);
  assert.match(seen[1].contents.at(-1).parts[0].text, /не вызвал ни одной функции/);
  assert.match(reply, /21/);
});

test('служебные пометки модели вырезаются из ответа и из старой истории', async () => {
  const user = loadUser(231);
  user.history = [{ role: 'user', text: 'розетки' }, { role: 'model', text: 'Внёс.\n[служебно, выполнено: add_item({"code":"3.3"})]' }];
  const seen = mockGemini([say('Готово.\n[служебно, выполнено: set_item_price({"code":"9.1","price":1})]')]);
  const { reply } = await runAgent(231, user, { text: 'привет' });
  assert.equal(reply, 'Готово.');
  assert.ok(seen[0].contents.every((c) => !c.parts.some((p) => /служебно/.test(p.text || ''))));
});

test('честный ответ без заявлений о действиях не вызывает лишнего замечания', async () => {
  const user = loadUser(232);
  const seen = mockGemini([say('Уточните материал стен.')]);
  const { reply } = await runAgent(232, user, { text: 'розетки' });
  assert.equal(reply, 'Уточните материал стен.');
  assert.equal(seen.length, 1);
});


test('обучение: set_norm и remember_rule сохраняются на диск и попадают в инструкцию следующего запроса', async () => {
  const { saveUser } = await import('../src/store.js');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const user = loadUser(240);
  mockGemini([
    fc('add_custom_item', { name: 'Саморез', unit: 'шт.', price: 0.2, category_id: '9' }),
    say('Позицию завёл, запоминаю норму.')
  ]);
  await runAgent(240, user, { text: 'саморез по 20 копеек' });
  const code = Object.values(user.priceData.categories.at(-1).items).find((i) => i.name === 'Саморез').code;
  mockGemini([fc('set_norm', { code, per: 'point', qty: 3 }), fc('remember_rule', { text: 'Постоянным клиентам скидка 5%' }), say('Запомнил: на точку 3 самореза.')]);
  await runAgent(240, user, { text: 'на каждую точку считай 3 самореза, и постоянным скидка 5%' });
  saveUser(240);
  const onDisk = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'users', '240.json'), 'utf8'));
  assert.ok(onDisk.norms.some((n) => n.code === code && n.per === 'point' && n.qty === 3));
  assert.deepEqual(onDisk.rules, ['Постоянным клиентам скидка 5%']);
  // В следующем запросе (в том числе после перезапуска) норма и правило видны модели
  const seen = mockGemini([say('ок')]);
  await runAgent(240, user, { text: 'привет' });
  const sys = seen[0].systemInstruction.parts[0].text;
  assert.match(sys, /Саморез — 3 на каждую точку/);
  assert.match(sys, /1\. Постоянным клиентам скидка 5%/);
});

test('обучение: forget_rule удаляет правило по номеру', async () => {
  const user = loadUser(241);
  user.rules = ['первое', 'второе'];
  mockGemini([fc('forget_rule', { number: 1 }), say('Забыл.')]);
  await runAgent(241, user, { text: 'забудь правило 1' });
  assert.deepEqual(user.rules, ['второе']);
});

test('фото стены: рамки передаются через multi_frames, связки считает код', async () => {
  const user = loadUser(250);
  E.setPrice(user, '9.1', 1); E.setPrice(user, '9.2', 1);
  mockGemini([fc('add_consumables', { sockets: 7, sockets_loop: 5, multi_frames: [2] }), say('Расходники посчитал.')]);
  await runAgent(250, user, { text: 'розетки 7, одна двойная; шлейфов 5' });
  const est = E.activeEstimate(user);
  assert.equal(est.quantities['9.1'], 15);
  assert.equal(est.quantities['9.2'], 3);
  const seen = mockGemini([say('ок')]);
  await runAgent(250, user, { text: 'привет' });
  assert.match(seen[0].systemInstruction.parts[0].text, /multi_frames/);
  assert.ok(seen[0].tools[0].functionDeclarations.find((t) => t.name === 'add_consumables').parameters.properties.multi_frames);
});

test('фото объекта: разбор отдельным шагом, ответ формирует код (вопросы только по точкам без механизма)', async () => {
  const user = loadUser(251);
  const scanJson = JSON.stringify({
    frames: [{ sockets: 1, where: 'вверху слева' }, { sockets: 1, where: 'вверху по центру' }, { sockets: 1, where: 'вверху справа' },
      { sockets: 1, where: 'справа под трубой' }, { sockets: 1, where: 'у пола по центру' }, { sockets: 2, where: 'на синей стене слева' }],
    switches: [],
    empty_points: [{ kind: 'empty_box', where: 'зелёная коробка в плитке справа внизу' }, { kind: 'box_with_cable', where: 'у пола слева от розетки' }],
    openings: [{ kind: 'hood_hole', where: 'вверху по центру' }],
    unclear: ['изогнутая металлическая полоска слева']
  });
  const seen = mockGemini([
    fc('analyze_site_photo', {}),
    { candidates: [{ content: { role: 'model', parts: [{ text: '```json\n' + scanJson + '\n```' }] } }] }
  ]);
  const { reply, changed } = await runAgent(251, user, { images: [{ mimeType: 'image/jpeg', data: Buffer.from('x') }] });
  assert.equal(seen.length, 2, 'после разбора лишний вызов модели не нужен');
  assert.equal(changed, false, 'по фото в смету ничего не вносится');
  assert.match(reply, /Установлено розеток: 7 в 6 рамках \(одинарных 5, двойных 1\)/);
  assert.match(reply, /1 связок для перемычек/);
  assert.match(reply, /Точки без механизма \(2\):\n1\) пустая коробка — зелёная коробка в плитке/);
  assert.match(reply, /2\) подрозетник с торчащим проводом — у пола слева от розетки/);
  assert.match(reply, /Неясно \(не считал\): изогнутая металлическая полоска/);
  assert.doesNotMatch(reply, /ставим механизм/, 'про установленные розетки не спрашиваем');
  assert.equal(E.activeEstimate(user), null);
  // разбор запоминается и виден модели на следующих шагах (ответы «1 — розетка…»)
  const next = mockGemini([say('ок')]);
  await runAgent(251, user, { text: '1 — розетка, 2 — выключатель' });
  assert.match(next[0].systemInstruction.parts[0].text, /розеток 7 в 6 рамках \(многопостовые: 2\)/);
});

test('фото объекта: без картинки в сообщении инструмент честно отвечает ошибкой', async () => {
  const user = loadUser(252);
  const seen = mockGemini([fc('analyze_site_photo', {}), say('Пришлите фото объекта.')]);
  const { reply } = await runAgent(252, user, { text: 'посмотри фото' });
  assert.equal(reply, 'Пришлите фото объекта.');
  assert.equal(seen[1].contents.at(-1).parts[0].functionResponse.response.result.ok, false);
});

test('простота: в инструкции — максимум один вопрос и расходники без допроса', async () => {
  const user = loadUser(260);
  const seen = mockGemini([say('ок')]);
  await runAgent(260, user, { text: 'привет' });
  const sys = seen[0].systemInstruction.parts[0].text;
  assert.match(sys, /НЕ БОЛЬШЕ ОДНОГО короткого вопроса/);
  assert.match(sys, /НЕ задавай вопросов про расходники/);
  assert.doesNotMatch(sys, /как назвать смету/);
});

test('то же фото второй раз: бот не вносит, а предупреждает; «Внести всё равно» снимает блок', async () => {
  const { applySiteScan } = await import('../src/site.js');
  const scanJson = JSON.stringify({
    frames: [{ sockets: 1, at: [100, 100], photo: 1 }, { sockets: 1, at: [200, 500], photo: 1 }, { sockets: 2, at: [700, 100], photo: 1 }],
    empty_points: [{ kind: 'empty_box', at: [650, 780], photo: 1 }]
  });
  const vision = { candidates: [{ content: { role: 'model', parts: [{ text: scanJson }] } }] };
  const user = loadUser(270);
  const img = { images: [{ mimeType: 'image/jpeg', data: Buffer.from('x') }], photoIds: ['uid-1'] };

  mockGemini([fc('analyze_site_photo', {}), vision]);
  const first = await runAgent(270, user, img);
  assert.equal(first.scanned, 'scan');
  assert.equal(applySiteScan(user, 'done').ok, true);
  const before = JSON.stringify(E.activeEstimate(user).quantities);

  // то же фото присылают ещё раз (другой «загруженный» файл, но те же предметы на тех же местах)
  mockGemini([fc('analyze_site_photo', {}), vision]);
  const second = await runAgent(270, user, { ...img, photoIds: ['uid-2'] });
  assert.equal(second.scanned, 'dup');
  assert.match(second.reply, /уже внесено в эту смету/);
  assert.equal(applySiteScan(user, 'done').ok, false, 'кнопки разбора заблокированы');
  assert.equal(JSON.stringify(E.activeEstimate(user).quantities), before, 'смета не изменилась');
});

test('агент: сбой модели на втором шаге откатывает уже внесённое', async () => {
  let i = 0;
  globalThis.fetch = async () => {
    if (i++ === 0) return { ok: true, json: async () => fc('add_item', { code: '3.3', qty: 6 }), text: async () => '' };
    return { ok: false, status: 400, text: async () => 'boom' };
  };
  const user = loadUser(202);
  await assert.rejects(runAgent(202, user, { text: 'шесть розеток' }));
  const est = E.activeEstimate(user);
  assert.equal(est?.quantities?.['3.3'], undefined);
});

test('то же фото после внесения СЛОВАМИ: тоже дубль', async () => {
  const { applySiteScan } = await import('../src/site.js');
  const scanJson = JSON.stringify({
    frames: [{ sockets: 1, at: [100, 100], photo: 1 }, { sockets: 1, at: [200, 500], photo: 1 }, { sockets: 2, at: [700, 100], photo: 1 }],
    empty_points: [{ kind: 'empty_box', at: [650, 780], photo: 1 }]
  });
  const vision = { candidates: [{ content: { role: 'model', parts: [{ text: scanJson }] } }] };
  const user = loadUser(271);
  const img = { images: [{ mimeType: 'image/jpeg', data: Buffer.from('x') }], photoIds: ['w-1'] };

  mockGemini([fc('analyze_site_photo', {}), vision]);
  await runAgent(271, user, img);
  mockGemini([fc('add_item', { code: '3.3', qty: 5 }), say('Добавил')]);
  await runAgent(271, user, { text: 'тут монтаж мой' });
  const before = JSON.stringify(E.activeEstimate(user).quantities);

  mockGemini([fc('analyze_site_photo', {}), vision]);
  const second = await runAgent(271, user, { ...img, photoIds: ['w-2'] });
  assert.equal(second.scanned, 'dup');
  assert.equal(JSON.stringify(E.activeEstimate(user).quantities), before);
});

test('«Отменить» после внесения словами снимает блок с фото', async () => {
  const vision = { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify({ frames: [{ sockets: 1, at: [1, 1], photo: 1 }, { sockets: 1, at: [500, 500], photo: 1 }, { sockets: 1, at: [900, 900], photo: 1 }] }) }] } }] };
  const user = loadUser(272);
  mockGemini([fc('analyze_site_photo', {}), vision]);
  await runAgent(272, user, { images: [{ mimeType: 'image/jpeg', data: Buffer.from('x') }], photoIds: ['u-1'] });
  mockGemini([fc('add_item', { code: '3.3', qty: 3 }), say('Добавил')]);
  const words = await runAgent(272, user, { text: 'добавь 3 точки' });
  assert.equal(user.siteScan.applied, 'words');
  words.undo();
  assert.equal(user.siteScan.applied, null);
});

test('фото с подписью: подпись выполняется (вносится в смету), а не теряется', async () => {
  const scanJson = JSON.stringify({ frames: [{ sockets: 1, at: [100, 100], photo: 1 }, { sockets: 1, at: [200, 500], photo: 1 }, { sockets: 1, at: [700, 100], photo: 1 }] });
  const vision = { candidates: [{ content: { role: 'model', parts: [{ text: scanJson }] } }] };
  const user = loadUser(280);
  mockGemini([fc('analyze_site_photo', { note: 'чистовой монтаж' }), vision, fc('add_item', { code: '3.3', qty: 3 }), say('Внёс 3 точки.')]);
  const r = await runAgent(280, user, { text: 'Чистовой монтаж', images: [{ mimeType: 'image/jpeg', data: Buffer.from('x') }], photoIds: ['c-1'] });
  assert.equal(r.scanned, undefined, 'кнопки выбора не нужны — подпись выполнена');
  assert.equal(E.activeEstimate(user).quantities['3.3'], 3);
  assert.equal(user.siteScan.applied, 'words');
});

test('фото с подписью, но ИИ ничего не внёс: показываем разбор с кнопками', async () => {
  const scanJson = JSON.stringify({ frames: [{ sockets: 1, at: [100, 100], photo: 1 }, { sockets: 1, at: [200, 500], photo: 1 }, { sockets: 1, at: [700, 100], photo: 1 }] });
  const vision = { candidates: [{ content: { role: 'model', parts: [{ text: scanJson }] } }] };
  const user = loadUser(281);
  mockGemini([fc('analyze_site_photo', {}), vision, say('Что именно монтируете?')]);
  const r = await runAgent(281, user, { text: 'монтаж', images: [{ mimeType: 'image/jpeg', data: Buffer.from('x') }], photoIds: ['c-2'] });
  assert.equal(r.scanned, 'scan');
  assert.match(r.reply, /Что именно монтируете\?[\s\S]*Разобрал фото объекта/);
});
