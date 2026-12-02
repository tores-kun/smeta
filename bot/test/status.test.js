import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { startStatus } from '../src/status.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fakeIo({ failEdit = false } = {}) {
  const log = [];
  let n = 100;
  return {
    log,
    typing: async () => { log.push('typing'); },
    send: async (text, opts) => { log.push(['send', text, opts]); return ++n; },
    edit: async (id, text, opts) => { if (failEdit) throw new Error('cannot edit'); log.push(['edit', id, text, opts]); },
    del: async (id) => { log.push(['del', id]); }
  };
}
const sent = (io) => io.log.filter((x) => Array.isArray(x));

test('быстрая операция: статус не показывается, ответ отправляется обычным сообщением', async () => {
  const io = fakeIo();
  const st = startStatus(io, '⏳ Думаю', { delayMs: 200, tickMs: 1000 });
  await sleep(20);
  await st.finish('Готово', { reply_markup: 'kb' });
  assert.deepEqual(sent(io), [['send', 'Готово', { reply_markup: 'kb' }]]);
});

test('долгая операция: появляется статус со счётчиком, затем он ЗАМЕНЯЕТСЯ ответом (без нового сообщения)', async () => {
  const io = fakeIo();
  const st = startStatus(io, '📷 Разбираю фото', { delayMs: 10, tickMs: 40 });
  await sleep(130);
  await st.finish('Результат', { reply_markup: 'kb' });
  const calls = sent(io);
  assert.deepEqual(calls[0], ['send', '📷 Разбираю фото… ⏳', undefined]);
  assert.ok(calls.some((c) => c[0] === 'edit' && /Разбираю фото… \d+ с/.test(c[2])), 'счётчик обновляется');
  assert.deepEqual(calls.at(-1), ['edit', 101, 'Результат', { reply_markup: 'kb' }]);
  assert.equal(calls.filter((c) => c[0] === 'send').length, 1, 'ответ не отправляется отдельным сообщением');
});

test('статус сразу (delay 0) для фото, и ответ приходит правкой', async () => {
  const io = fakeIo();
  const st = startStatus(io, '📷 Разбираю фото', { delayMs: 0, tickMs: 1000 });
  await sleep(10);
  await st.finish('Разбор');
  assert.deepEqual(sent(io).map((c) => c[0]), ['send', 'edit']);
});

test('если править статус не вышло — удаляем его и шлём ответ новым сообщением', async () => {
  const io = fakeIo({ failEdit: true });
  const st = startStatus(io, '⏳ Думаю', { delayMs: 5, tickMs: 1000 });
  await sleep(40);
  await st.finish('Ответ');
  const calls = sent(io);
  assert.deepEqual(calls.map((c) => c[0]), ['send', 'del', 'send']);
  assert.equal(calls.at(-1)[1], 'Ответ');
});

test('после finish таймеры остановлены: больше ничего не отправляется', async () => {
  const io = fakeIo();
  const st = startStatus(io, '⏳ Думаю', { delayMs: 5, tickMs: 10 });
  await sleep(40);
  await st.finish('Ответ');
  const n = io.log.length;
  await sleep(60);
  assert.equal(io.log.length, n);
});
