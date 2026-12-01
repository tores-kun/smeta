// Движок сметы: все деньги считает код, а не ИИ.
import { findItem, defaultCombos } from './catalog.js';

export const CURRENCY = process.env.CURRENCY || 'BYN';
const COMBOS = defaultCombos();
export const getCombos = () => COMBOS;

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const todayISO = () => new Date().toISOString().slice(0, 10);

export function newEstimate(name) {
  return {
    id: uid(),
    name: name || 'Смета без названия',
    client: '',
    address: '',
    date: todayISO(),
    comment: '',
    quantities: {},
    adjustments: [], // [{label, percent}] — скидки (<0) и надбавки/коэффициенты (>0), от суммы позиций
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
}

export function activeEstimate(user) {
  return user.estimates[user.activeId] || null;
}

export function ensureActive(user) {
  let est = activeEstimate(user);
  if (!est) {
    est = newEstimate();
    user.estimates[est.id] = est;
    user.activeId = est.id;
  }
  return est;
}

export const touch = (est) => { est.updatedAt = Date.now(); };

export function snapshot(est) {
  const { name, client, address, date, comment, quantities } = est;
  return JSON.parse(JSON.stringify({ name, client, address, date, comment, quantities, adjustments: est.adjustments || [] }));
}
export function restore(est, snap) {
  Object.assign(est, JSON.parse(JSON.stringify(snap)));
  touch(est);
}

export function addQty(user, est, code, delta) {
  const found = findItem(user.priceData, code);
  if (!found) return { ok: false, error: `Позиции с кодом ${code} нет в прайсе` };
  const next = round2((est.quantities[code] || 0) + delta);
  if (next > 0) est.quantities[code] = next; else delete est.quantities[code];
  touch(est);
  return lineInfo(found.item, est.quantities[code] || 0);
}

export function setQty(user, est, code, qty) {
  const found = findItem(user.priceData, code);
  if (!found) return { ok: false, error: `Позиции с кодом ${code} нет в прайсе` };
  if (qty > 0) est.quantities[code] = round2(qty); else delete est.quantities[code];
  touch(est);
  return lineInfo(found.item, est.quantities[code] || 0);
}

function lineInfo(item, qty) {
  return { ok: true, code: item.code, name: item.name, unit: item.unit, price: item.price, qty_total: qty, line_sum: round2(qty * item.price) };
}

const matchesWhen = (when, sel) => !when || Object.entries(when).every(([k, v]) => sel[k] === v);

// Тот же алгоритм, что в combo-ui.js (computeComboLines).
export function computeComboLines(user, combo, selections, inputs, multiplier) {
  const lines = [];
  for (const line of combo.lines) {
    if (!matchesWhen(line.when, selections)) continue;
    let qty;
    if (line.qty !== undefined) qty = line.qty;
    else if (line.fromInput) qty = Number(inputs[line.fromInput]) || 0;
    else if (line.fromInputTimes) qty = (Number(inputs[line.fromInputTimes.input]) || 0) * line.fromInputTimes.factor;
    else qty = 0;
    if (!line.skipMultiplier) qty *= multiplier;
    if (qty <= 0) continue;
    const found = findItem(user.priceData, line.code);
    if (!found) continue;
    lines.push({ code: line.code, name: found.item.name, unit: found.item.unit, price: found.item.price, qty, sum: round2(qty * found.item.price) });
  }
  return lines;
}

// Проверяет параметры и применяет комбо. Возвращает {ok:false, error} с подсказкой, чего не хватает.
export function applyCombo(user, est, { combo_id, selections = {}, inputs = {}, multiplier = 1 }) {
  const combo = COMBOS.find((c) => c.id === combo_id);
  if (!combo) return { ok: false, error: `Комбо ${combo_id} не существует` };
  const sel = {};
  if (combo.type === 'param') {
    for (const p of combo.params) {
      const val = selections[p.id];
      if (val === undefined) {
        // параметр может быть неактуален (например, материал при открытой проводке) — берём первый вариант, как в приложении
        sel[p.id] = p.options[0].id;
        continue;
      }
      if (!p.options.some((o) => o.id === val)) {
        return { ok: false, error: `Параметр ${p.id}: допустимо ${p.options.map((o) => o.id).join(', ')}` };
      }
      sel[p.id] = val;
    }
  }
  const inp = {};
  for (const i of combo.inputs || []) inp[i.id] = inputs[i.id] !== undefined ? Number(inputs[i.id]) || 0 : i.default;
  const mult = combo.type === 'param' ? Math.max(1, Math.round(Number(multiplier) || 1)) : 1;
  const lines = combo.type === 'template'
    ? combo.lines.map((l) => {
        const f = findItem(user.priceData, l.code);
        return f && { code: l.code, name: f.item.name, unit: f.item.unit, price: f.item.price, qty: l.qty, sum: round2(l.qty * f.item.price) };
      }).filter(Boolean)
    : computeComboLines(user, combo, sel, inp, mult);
  if (!lines.length) return { ok: false, error: 'Для этих параметров не получилось ни одной строки' };
  for (const l of lines) addQty(user, est, l.code, l.qty);
  return { ok: true, combo: combo.name, applied: lines, added_sum: round2(lines.reduce((a, l) => a + l.sum, 0)) };
}

// Расходники к розеткам и выключателям. Нормы по умолчанию — от электрика:
// розетка (приходят два кабеля, шлейф) — 3 гильзы; крайняя на линии с одним кабелем — без гильз;
// выключатель — 1 гильза; перемычки — 3 шт. на каждую пару соседних розеток в многопостовой рамке.
export const CONSUMABLE_CODES = { ferrule: '9.1', jumper: '9.2' };
export const CONSUMABLE_NORMS = { ferrulesPerSocket: 3, ferrulesPerSwitch: 1, jumpersPerLink: 3 };

export function addConsumables(user, est, a = {}) {
  const n = (v, d = 0) => (v === undefined || v === null || v === '' ? d : Math.max(0, Number(v) || 0));
  const ferrules = round2(
    n(a.sockets_with_ferrules) * n(a.ferrules_per_socket, CONSUMABLE_NORMS.ferrulesPerSocket) +
    n(a.switches) * n(a.ferrules_per_switch, CONSUMABLE_NORMS.ferrulesPerSwitch)
  );
  const jumpers = round2(n(a.post_links) * n(a.jumpers_per_link, CONSUMABLE_NORMS.jumpersPerLink));
  if (ferrules <= 0 && jumpers <= 0) return { ok: false, error: 'Расходников к добавлению нет (все количества нулевые)' };
  const applied = [];
  if (ferrules > 0) applied.push(addQty(user, est, CONSUMABLE_CODES.ferrule, ferrules));
  if (jumpers > 0) applied.push(addQty(user, est, CONSUMABLE_CODES.jumper, jumpers));
  if (applied.some((l) => !l.ok)) return { ok: false, error: 'В прайсе нет позиций расходников (9.1, 9.2)' };
  const price_missing = applied.filter((l) => !l.price).map((l) => ({ code: l.code, name: l.name }));
  return {
    ok: true,
    applied,
    added_sum: round2(applied.reduce((s, l) => s + l.price * (l.code === CONSUMABLE_CODES.ferrule ? ferrules : jumpers), 0)),
    ...(price_missing.length ? { price_missing, note: 'У этих позиций в прайсе цена 0 — спроси у пользователя цену за штуку и вызови set_item_price' } : {})
  };
}

export function setAdjustment(est, label, percent) {
  est.adjustments = est.adjustments || [];
  const existing = est.adjustments.find((a) => a.label.toLowerCase() === label.toLowerCase());
  if (percent === 0) {
    est.adjustments = est.adjustments.filter((a) => a !== existing);
  } else if (existing) existing.percent = percent;
  else est.adjustments.push({ label, percent });
  touch(est);
}

export function totals(user, est) {
  let subtotal = 0;
  let count = 0;
  for (const cat of user.priceData.categories) {
    for (const item of cat.items) {
      const q = est.quantities[item.code] || 0;
      if (q > 0) { subtotal += q * item.price; count++; }
    }
  }
  subtotal = round2(subtotal);
  const adjustments = (est.adjustments || []).map((a) => ({ ...a, amount: round2((subtotal * a.percent) / 100) }));
  const total = round2(subtotal + adjustments.reduce((s, a) => s + a.amount, 0));
  return { subtotal, adjustments, total, count };
}

// Строки сметы по разделам — для сообщения, PDF и Excel.
export function buildRows(user, est) {
  const rows = [];
  for (const cat of user.priceData.categories) {
    const items = cat.items.filter((i) => (est.quantities[i.code] || 0) > 0);
    if (!items.length) continue;
    rows.push({ type: 'cat', title: cat.title });
    for (const item of items) {
      const qty = est.quantities[item.code];
      rows.push({ type: 'item', code: item.code, name: item.name, unit: item.unit, price: item.price, qty, sum: round2(qty * item.price) });
    }
  }
  return rows;
}

export const fmt = (n) => new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

export function addCustomItem(user, { name, unit, price, category_id }) {
  const cat = user.priceData.categories.find((c) => c.id === category_id) || user.priceData.categories[user.priceData.categories.length - 1];
  const code = 'c-' + uid();
  cat.items.push({ code, name, unit: unit || 'шт.', price: Number(price) || 0, custom: true });
  return { ok: true, code, category: cat.title, name, unit: unit || 'шт.', price: Number(price) || 0 };
}

export function setPrice(user, code, price) {
  const found = findItem(user.priceData, code);
  if (!found) return { ok: false, error: `Позиции ${code} нет в прайсе` };
  found.item.price = Number(price) || 0;
  return { ok: true, code, name: found.item.name, price: found.item.price };
}

// Формат файла, который понимает импорт PWA-приложения.
export function toPwaPayload(user, est) {
  const prices = {};
  for (const code of Object.keys(est.quantities)) {
    const f = findItem(user.priceData, code);
    if (f) prices[code] = { name: f.item.name, unit: f.item.unit, price: f.item.price };
  }
  return {
    type: 'smeta-elektrika-estimate',
    formatVersion: 1,
    appVersion: null,
    exportedAt: new Date().toISOString(),
    estimate: { name: est.name, client: est.client, address: est.address, date: est.date, comment: est.comment, quantities: est.quantities },
    prices
  };
}
