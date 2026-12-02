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

test('расходники: 3 гильзы на розетку-шлейф, 1 на выключатель, 3 перемычки на связку', () => {
  const [u, est] = fresh(110);
  E.setPrice(u, '9.1', 0.5);
  E.setPrice(u, '9.2', 2);
  // 6 розеток: 2 крайние с одним кабелем (без гильз) → 4 со шлейфом; 3 выключателя; 2 связки в многопостовых
  const r = E.addConsumables(u, est, { sockets_with_ferrules: 4, switches: 3, post_links: 2 });
  assert.equal(r.ok, true);
  assert.equal(est.quantities['9.1'], 15); // 4×3 + 3×1
  assert.equal(est.quantities['9.2'], 6);  // 2×3
  assert.equal(r.added_sum, 15 * 0.5 + 6 * 2);
  assert.equal(r.price_missing, undefined);
});

test('расходники: нулевая цена помечается, чтобы бот спросил цену; своя норма учитывается', () => {
  const [u, est] = fresh(111);
  E.setNorm(u, { code: '9.1', per: 'socket_loop', qty: 2 }); // своя норма вместо 3
  const r = E.addConsumables(u, est, { sockets_loop: 2 });
  assert.equal(est.quantities['9.1'], 4);
  assert.deepEqual(r.price_missing.map((x) => x.code), ['9.1']);
  assert.equal(E.addConsumables(u, est, {}).ok, false);
});

test('старый прайс пользователя получает раздел «Расходные материалы» автоматически', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { defaultPriceData } = await import('../src/catalog.js');
  const old = defaultPriceData();
  old.categories = old.categories.filter((c) => c.id !== '9');
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'users', '900.json'), JSON.stringify({ priceData: old, estimates: {}, activeId: null }));
  const u = loadUser(900);
  assert.ok(u.priceData.categories.some((c) => c.id === '9' && c.items.length === 2));
});


test('нормы: «на точку считай 3 самореза» — своя позиция + норма, считается кодом', () => {
  const [u, est] = fresh(112);
  const item = E.addCustomItem(u, { name: 'Саморез', unit: 'шт.', price: 0.2, category_id: '9' });
  assert.equal(E.setNorm(u, { code: item.code, per: 'point', qty: 3 }).ok, true);
  // 5 розеток (из них 3 шлейфа) и 2 выключателя: самореза 3 × (5 + 2) = 21; гильзы 3×3 + 2×1 = 11
  const r = E.addConsumables(u, est, { sockets: 5, sockets_loop: 3, switches: 2 });
  assert.equal(r.ok, true);
  assert.equal(est.quantities[item.code], 21);
  assert.equal(est.quantities['9.1'], 11);
});

test('нормы: изменение и удаление; неизвестная позиция и неверное «на что» отклоняются', () => {
  const [u] = fresh(113);
  assert.equal(E.setNorm(u, { code: '9.2', per: 'link', qty: 2 }).ok, true);
  assert.equal(E.getNorms(u).find((n) => n.code === '9.2').qty, 2);
  assert.equal(E.setNorm(u, { code: '9.2', per: 'link', qty: 0 }).removed, true);
  assert.equal(E.getNorms(u).some((n) => n.code === '9.2'), false);
  assert.equal(E.setNorm(u, { code: '99.9', per: 'point', qty: 1 }).ok, false);
  assert.equal(E.setNorm(u, { code: '9.1', per: 'everything', qty: 1 }).ok, false);
});

test('расходники: повторный вызов пересчитывает, а не прибавляет (баг «42 гильзы вместо 21»)', () => {
  const [u, est] = fresh(114);
  E.setPrice(u, '9.1', 1);
  E.addConsumables(u, est, { sockets_loop: 7 });                    // «по умолчанию»
  assert.equal(est.quantities['9.1'], 21);
  E.addConsumables(u, est, { sockets_loop: 7, post_links: 1 });     // «одна двойная» — модель снова передала розетки
  assert.equal(est.quantities['9.1'], 21);                          // не 42
  assert.equal(est.quantities['9.2'], 3);
  E.addConsumables(u, est, { sockets_loop: 5, switches: 2, post_links: 1 }); // пользователь уточнил
  assert.equal(est.quantities['9.1'], 17);                          // 5×3 + 2×1
});

test('расходники: ручная правка поверх расчёта сохраняется, откат возвращает прежние количества', () => {
  const [u, est] = fresh(115);
  E.addConsumables(u, est, { sockets_loop: 7 });
  E.setQty(u, est, '9.1', 30);                                      // вручную +9
  const snap = E.snapshot(est);
  E.addConsumables(u, est, { sockets_loop: 7 });
  assert.equal(est.quantities['9.1'], 30);
  E.addConsumables(u, est, { sockets_loop: 4 });
  assert.equal(est.quantities['9.1'], 21);                          // 30 − 21 + 12
  E.restore(est, snap);
  assert.deepEqual(est.consumablesApplied, { '9.1': 21 });
});

test('отображение: у собственных позиций нет «c-…» кода', () => {
  assert.equal(E.shownCode('3.3'), '3.3');
  assert.equal(E.shownCode('c-mx5qd0ikp7dsl'), '');
});

test('рамки: двойная = 1 связка, тройная = 2; одинарные не дают перемычек', () => {
  const [u, est] = fresh(116);
  // как на фото: 7 розеток в 6 рамках — пять одинарных и одна двойная
  const r = E.addConsumables(u, est, { sockets: 7, sockets_loop: 7, multi_frames: [2] });
  assert.equal(est.quantities['9.2'], 3);             // 1 связка × 3
  const r2 = E.addConsumables(u, est, { sockets: 10, sockets_loop: 10, multi_frames: [2, 3, 1] });
  assert.equal(est.quantities['9.2'], 9);             // (1 + 2 + 0) × 3
  assert.equal(r2.ok, true);
});

test('normsText для человека не показывает служебный код своей позиции', async () => {
  const E2 = await import('../src/estimate.js');
  const user = (await import('../src/store.js')).loadUser(990);
  const r = E2.addCustomItem(user, { name: 'Саморез', price: 0.1 });
  E2.setNorm(user, { code: r.code, per: 'point', qty: 3 });
  assert.match(E2.normsText(user), /c-\S+ Саморез/);
  assert.match(E2.normsText(user, { forUser: true }), /^9\.1 Гильза[\s\S]*\nСаморез — 3 на каждую точку/m);
});
