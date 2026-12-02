import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeScan, scanMessage, scanTotals } from '../src/vision.js';

test('normalizeScan: мусор и пропуски в ответе модели не ломают разбор', () => {
  const s = normalizeScan({ frames: [{ sockets: '2' }, { sockets: 0 }, null], empty_points: [{ kind: 'weird' }], openings: 'нет' });
  assert.deepEqual(s.frames.map((f) => f.sockets), [2, 1, 1]);
  assert.equal(s.empty_points[0].kind, 'empty_box');
  assert.deepEqual(s.openings, []);
  assert.deepEqual(s.switches, []);
});

test('scanTotals: рамки и связки', () => {
  const t = scanTotals(normalizeScan({ frames: [{ sockets: 1 }, { sockets: 3 }, { sockets: 2 }] }));
  assert.equal(t.sockets, 6);
  assert.equal(t.frames, 3);
  assert.deepEqual(t.multi, [3, 2]);
});

test('scanMessage: если точек без механизма нет — про них не спрашивает; шлейфы и «выполнено/смонтировать» спрашивает всегда', () => {
  const m = scanMessage(normalizeScan({ frames: [{ sockets: 1, where: 'слева' }], switches: [{ keys: 1 }] }));
  assert.match(m, /Точек без механизма не вижу/);
  assert.doesNotMatch(m, /Что ставим/);
  assert.match(m, /Выключателей: 1/);
  assert.match(m, /уже выполнено .* или нужно смонтировать/);
  assert.match(m, /со шлейфом/);
});
