import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadUser } from '../src/store.js';
import * as E from '../src/estimate.js';
import { normalizeScan } from '../src/vision.js';
import { applySiteScan } from '../src/site.js';

// Кухня с фото: 7 розеток в 6 рамках (одна двойная), 2 точки без механизма.
const kitchen = () => normalizeScan({
  frames: [1, 1, 1, 1, 1, 2].map((n) => ({ sockets: n })),
  empty_points: [{ kind: 'empty_box' }, { kind: 'box_with_cable' }],
  openings: [{ kind: 'hood_hole' }]
});
const prepared = (id) => {
  const u = loadUser(id);
  E.setPrice(u, '9.1', 1); E.setPrice(u, '9.2', 1);
  u.siteScan = { at: '2026-12-02', scan: kitchen() };
  return u;
};

test('кнопка «Уже сделано»: 7 розеток, 21 гильза, 3 перемычки — без единого вопроса', () => {
  const u = prepared(301);
  const r = applySiteScan(u, 'done');
  assert.equal(r.ok, true);
  const est = E.activeEstimate(u);
  assert.equal(est.quantities['3.3'], 7);
  assert.equal(est.quantities['9.1'], 21);
  assert.equal(est.quantities['9.2'], 3);
  assert.match(r.text, /Допущения: все розетки считал шлейфами/);
});

test('кнопка «Нужно смонтировать»: только точки без механизма (как розетки), перемычек нет', () => {
  const u = prepared(302);
  const r = applySiteScan(u, 'todo');
  assert.equal(r.ok, true);
  const est = E.activeEstimate(u);
  assert.equal(est.quantities['3.3'], 2);
  assert.equal(est.quantities['9.1'], 6);
  assert.equal(est.quantities['9.2'], undefined);
});

test('повторное нажатие не удваивает, «Отменить» всё возвращает', () => {
  const u = prepared(303);
  const first = applySiteScan(u, 'done');
  assert.equal(applySiteScan(u, 'done').ok, false);
  assert.equal(applySiteScan(u, 'todo').ok, false);
  assert.equal(E.activeEstimate(u).quantities['3.3'], 7);
  first.undo();
  assert.equal(E.activeEstimate(u).quantities['3.3'], undefined);
  assert.deepEqual(E.activeEstimate(u).consumablesApplied, {});
});

test('расходники от фото добавляются поверх уже внесённых, а не затирают их', () => {
  const u = prepared(304);
  const est = E.ensureActive(u);
  E.setQty(u, est, '3.3', 3);
  E.addConsumables(u, est, { sockets_loop: 3 });       // 9 гильз из текста
  applySiteScan(u, 'todo');                            // +2 точки → +6 гильз
  assert.equal(est.quantities['9.1'], 15);
  assert.equal(est.quantities['3.3'], 5);
});

test('нет разбора или нечего вносить — понятное сообщение, смета не меняется', () => {
  const u = loadUser(305);
  assert.equal(applySiteScan(u, 'done').ok, false);
  u.siteScan = { at: 'x', scan: normalizeScan({}) };
  assert.equal(applySiteScan(u, 'todo').ok, false);
  assert.equal(E.activeEstimate(u), null);
});

test('кнопка вносит поверх текущей сметы без лишних предупреждений; «Отменить» возвращает прежнее', () => {
  const u = prepared(306);
  const est = E.ensureActive(u);
  E.setQty(u, est, '3.3', 7);
  const r = applySiteScan(u, 'done');
  assert.equal(est.quantities['3.3'], 14);
  assert.doesNotMatch(r.text, /⚠️|уже было/);
  r.undo();
  assert.equal(est.quantities['3.3'], 7);
});

import { findDuplicate, duplicateMessage } from '../src/site.js';

const at = (y, x, photo = 1) => ({ at: [y, x], photo });
const scene = (shift = 0) => normalizeScan({
  frames: [[100, 100], [150, 500], [140, 900], [600, 880], [900, 480], [700, 100]].map(([y, x], i) => ({ sockets: i === 5 ? 2 : 1, ...at(y + shift, x + shift) })),
  empty_points: [{ kind: 'empty_box', ...at(650 + shift, 780) }, { kind: 'box_with_cable', ...at(920 + shift, 400) }]
});

test('защита от дубля: тот же файл Telegram (id) — дубль, даже если разбор другой', () => {
  const u = loadUser(310);
  u.siteScan = { at: 'x', scan: scene(), photoIds: ['AQAD-same'] };
  E.setPrice(u, '9.1', 1);
  applySiteScan(u, 'done');
  const est = E.activeEstimate(u);
  assert.ok(findDuplicate(est, ['AQAD-same'], normalizeScan({ frames: [{ sockets: 1 }] })));
  assert.equal(findDuplicate(est, ['AQAD-other'], normalizeScan({ frames: [{ sockets: 1 }] })), null);
});

test('защита от дубля: перезалитое то же фото (чуть сдвинутые координаты, другой id) определяется по расположению', () => {
  const u = loadUser(311);
  u.siteScan = { at: 'x', scan: scene(), photoIds: ['id-1'] };
  applySiteScan(u, 'done');
  const est = E.activeEstimate(u);
  const dup = findDuplicate(est, ['id-2'], scene(15));        // сдвиг 15 — тот же кадр
  assert.ok(dup);
  assert.match(duplicateMessage(dup), /уже внесено в эту смету .*уже сделано/);
});

test('защита от дубля: другая стена не считается дублем', () => {
  const u = loadUser(312);
  u.siteScan = { at: 'x', scan: scene(), photoIds: ['id-1'] };
  applySiteScan(u, 'done');
  const other = normalizeScan({ frames: [{ sockets: 1, ...at(300, 300) }, { sockets: 1, ...at(310, 650) }, { sockets: 3, ...at(700, 500) }], switches: [{ keys: 1, ...at(400, 50) }] });
  assert.equal(findDuplicate(E.activeEstimate(u), ['id-9'], other), null);
});

test('отмена внесения фото убирает запись — то же фото можно внести снова', () => {
  const u = loadUser(313);
  u.siteScan = { at: 'x', scan: scene(), photoIds: ['id-1'] };
  const r = applySiteScan(u, 'done');
  assert.ok(findDuplicate(E.activeEstimate(u), ['id-1'], scene()));
  r.undo();
  assert.equal(findDuplicate(E.activeEstimate(u), ['id-1'], scene()), null);
});

test('после «Отменить» кнопки разбора снова работают', () => {
  const u = prepared(303);
  const r = applySiteScan(u, 'todo');
  r.undo();
  assert.equal(applySiteScan(u, 'done').ok, true);
});
