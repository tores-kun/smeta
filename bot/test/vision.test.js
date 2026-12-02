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

test('scanMessage: без допроса — только что увидел и просьба нажать кнопку', () => {
  const m = scanMessage(normalizeScan({ frames: [{ sockets: 1, where: 'слева' }], switches: [{ keys: 1 }] }));
  assert.match(m, /Точек без механизма не вижу/);
  assert.match(m, /Выключателей: 1/);
  assert.match(m, /Нажмите кнопку/);
  assert.doesNotMatch(m, /Уточните|Верно посчитал|\?/);   // ни одного вопроса
});

test('дедупликация: один предмет, посчитанный дважды (рядом на одном фото), схлопывается; далёкие и без координат остаются', () => {
  const s = normalizeScan({
    frames: [
      { sockets: 1, at: [320, 210], photo: 1 },
      { sockets: 1, at: [330, 220], photo: 1 },   // тот же предмет — дубль
      { sockets: 1, at: [330, 220], photo: 2 },   // другое фото — не дубль
      { sockets: 1, at: [900, 800], photo: 1 },   // далеко — другой предмет
      { sockets: 1 }                              // без координат — не трогаем
    ],
    empty_points: [{ kind: 'box_with_cable', at: [500, 100], photo: 1 }, { kind: 'box_with_cable', at: [505, 108], photo: 1 }]
  });
  assert.equal(s.frames.length, 4);
  assert.equal(s.empty_points.length, 1);
});
