import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test';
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
