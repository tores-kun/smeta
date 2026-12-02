import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { KeyPool, parseKeys, classifyFailure, mask } from '../src/keys.js';

test('parseKeys: запятые, пробелы, переводы строк, повторы и пустое', () => {
  assert.deepEqual(parseKeys('a, b;c\nd', 'b', undefined, ''), ['a', 'b', 'c', 'd']);
  assert.deepEqual(parseKeys(undefined, ''), []);
});

test('mask: ключ не раскрывается', () => {
  assert.equal(mask('AIzaSyABCDEFGHIJKLMNOP'), 'AIza…MNOP');
  assert.doesNotMatch(mask('AIzaSyABCDEFGHIJKLMNOP'), /ABCDEFGH/);
});

test('classifyFailure: суточный лимит — час, минутный — по retryDelay, неверный ключ — час, остальное — не про ключ', () => {
  assert.deepEqual(classifyFailure(429, 'Quota exceeded ... PerDay ...'), { kind: 'quota', ms: 3600000 });
  assert.deepEqual(classifyFailure(429, '"retryDelay": "27s"'), { kind: 'quota', ms: 28000 });
  assert.deepEqual(classifyFailure(429, 'RESOURCE_EXHAUSTED'), { kind: 'quota', ms: 60000 });
  assert.equal(classifyFailure(401, '').kind, 'invalid');
  assert.equal(classifyFailure(400, 'API key not valid. Please pass a valid API key.').kind, 'invalid');
  assert.equal(classifyFailure(404, 'model not found'), null);
  assert.equal(classifyFailure(504, 'timeout'), null);
});

test('пул: липкий текущий ключ, при отказе — соседний, пауза истекает по времени', () => {
  let t = 1000;
  const pool = new KeyPool(() => ['k1', 'k2', 'k3'], { now: () => t });
  assert.deepEqual(pool.order('m'), ['k1', 'k2', 'k3']);
  pool.ok('k2');
  assert.deepEqual(pool.order('m'), ['k2', 'k3', 'k1']);      // работаем на k2, пока он живой
  pool.fail('k2', 'm', { kind: 'quota', ms: 60000 });
  assert.deepEqual(pool.order('m'), ['k3', 'k1']);            // k2 на паузе, текущим стал k3
  assert.deepEqual(pool.order('other-model'), ['k3', 'k1', 'k2']); // пауза только для этой модели
  t += 61000;
  assert.ok(pool.order('m').includes('k2'));                  // пауза закончилась
});

test('пул: статус показывает паузы без самих ключей', () => {
  const pool = new KeyPool(() => ['AIzaSyAAAAAAAAAA1111', 'AIzaSyBBBBBBBBBB2222']);
  pool.fail('AIzaSyAAAAAAAAAA1111', 'gemini-3.8-flash', { kind: 'quota', ms: 120000 });
  const st = pool.status();
  assert.equal(st[0].pauses[0].slot, 'gemini-3.8-flash');
  assert.equal(st[0].pauses[0].minutes, 2);
  assert.equal(st[1].current, true);
  assert.ok(!JSON.stringify(st).includes('AAAAAAAAAA1111'));
});
