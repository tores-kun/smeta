import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadUser } from '../src/store.js';
import * as E from '../src/estimate.js';

const fresh = (id) => { const u = loadUser(id); return [u, E.ensureActive(u)]; };

test('комбо «точка розетки» — кирпич, скрытая: 5 строк и верная сумма', () => {
  const [u, est] = fresh(101);
  const r = E.applyCombo(u, est, { combo_id: 'combo_socket', selections: { material: 'kirpich', mount: 'flush' }, inputs: { cable: 40, shtroba: 25 }, multiplier: 6 });
  assert.equal(r.ok, true);
  assert.equal(r.added_sum, 599);
  assert.equal(E.totals(u, est).total, 599);
  assert.equal(est.quantities['1.2'], 6);   // отверстия поштучно × 6
  assert.equal(est.quantities['2.4'], 40);  // кабель — всего, без умножения
  assert.equal(est.quantities['1.6'], 25);
});

test('комбо: неверный параметр даёт понятную ошибку', () => {
  const [u, est] = fresh(102);
  const r = E.applyCombo(u, est, { combo_id: 'combo_socket', selections: { material: 'wood' } });
  assert.equal(r.ok, false);
  assert.match(r.error, /material/);
});

test('add / set / удаление позиции и неизвестный код', () => {
  const [u, est] = fresh(103);
  E.addQty(u, est, '8.8', 1);
  E.addQty(u, est, '8.8', 2);
  assert.equal(est.quantities['8.8'], 3);
  E.setQty(u, est, '8.8', 0);
  assert.equal(est.quantities['8.8'], undefined);
  assert.equal(E.addQty(u, est, '99.9', 1).ok, false);
});

test('скидка и надбавка считаются от суммы позиций', () => {
  const [u, est] = fresh(104);
  E.setQty(u, est, '8.8', 4); // 4 × 50 = 200
  E.setAdjustment(est, 'Скидка', -10);
  E.setAdjustment(est, 'Высота', 20);
  const t = E.totals(u, est);
  assert.equal(t.subtotal, 200);
  assert.equal(t.total, 220); // 200 − 20 + 40
  E.setAdjustment(est, 'Скидка', 0);
  assert.equal(E.totals(u, est).total, 240);
});

test('snapshot/restore откатывают количества и реквизиты', () => {
  const [u, est] = fresh(105);
  E.setQty(u, est, '8.8', 2);
  const snap = E.snapshot(est);
  E.setQty(u, est, '8.8', 9);
  est.client = 'Другой';
  E.restore(est, snap);
  assert.equal(est.quantities['8.8'], 2);
  assert.equal(est.client, '');
});

test('собственная позиция попадает в прайс и считается', () => {
  const [u, est] = fresh(106);
  const r = E.addCustomItem(u, { name: 'Монтаж сирены', unit: 'шт.', price: 33, category_id: '8' });
  E.addQty(u, est, r.code, 2);
  assert.equal(E.totals(u, est).total, 66);
});
