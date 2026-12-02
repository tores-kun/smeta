// Разбор фото объекта отдельным строгим шагом: модель только ОПИСЫВАЕТ увиденное (JSON),
// а сообщение и вопросы пользователю формирует код — так нельзя «спросить про установленную розетку».
import { generate } from './llm/gemini.js';

const PROMPT = `Ты разбираешь фото электромонтажа на объекте. Верни ТОЛЬКО JSON без пояснений и без markdown.

Формат:
{"frames":[{"sockets":1,"where":"...","at":[y,x],"photo":1}],
 "switches":[{"keys":1,"where":"...","at":[y,x],"photo":1}],
 "empty_points":[{"kind":"empty_box","where":"...","at":[y,x],"photo":1}],
 "openings":[{"kind":"hood_hole","where":"...","at":[y,x],"photo":1}],
 "unclear":["..."]}

at — центр предмета на фото в координатах от 0 до 1000: y сверху вниз, x слева направо. photo — номер фото (1, 2, …). Для КАЖДОГО предмета координаты обязательны: по ним проверяют, что один и тот же предмет не посчитан дважды.

Определения (строго):
- УСТАНОВЛЕННАЯ розетка или выключатель — на стене виден лицевой механизм: накладка/рамка с гнёздами или клавишей. Только такие идут в frames и switches. Они НЕ «точки без механизма».
- Рамка с несколькими розетками (двойная, тройная и т.д.) — ОДНА запись в frames, sockets = число розеток в рамке (двойная = 2).
- Точка без механизма: лицевой накладки нет, но есть подрозетник или отверстие в стене. kind: "empty_box" — пустая монтажная коробка (в том числе цветная, в плитке или в стене); "box_with_cable" — подрозетник или отверстие, из которого торчит провод или кабель.
- openings: крупные круглые отверстия под вытяжку или вентиляцию (kind "hood_hole"), прочие отверстия (kind "other").
- Точка без механизма — ТОЛЬКО там, где есть отверстие или коробка (тёмное или цветное круглое углубление в стене/полу/плитке). Торчащая из стены полоска, проволока или кабель БЕЗ отверстия или коробки — НЕ точка: запиши в unclear.
- Трубы, короба, плитка, мебель, инструмент — НЕ точки. Если сомневаешься, что это, добавь в unclear, а не в empty_points.
- "where" — коротко, где на фото (например "вверху слева", "у пола, слева от розетки", "справа в плитке").
- Каждый предмет считай ОДИН раз и перед ответом пройдись по фото ещё раз и убедись, что нет двух записей про один предмет. Если фото несколько, не считай дважды одну и ту же стену.
- Нечего перечислить — пустой список.`;

// Второй проход — только точки без механизма, обход фото по зонам: мелкие предметы (например, цветная
// коробка в плитке) на общем проходе пропускаются, а по зонам замечаются заметно чаще.
const PROMPT_POINTS = `Ты ищешь на фото электромонтажа ТОЛЬКО точки без механизма. Верни ТОЛЬКО JSON без пояснений и без markdown.

Точка без механизма — место, где должна стоять розетка/выключатель, но лицевой накладки нет, а есть подрозетник (монтажная коробка) или отверстие в стене, плитке или полу:
- "empty_box" — пустая коробка, в том числе МАЛЕНЬКАЯ и ЦВЕТНАЯ (зелёная, оранжевая, синяя, серая круглая пластиковая коробка), особенно В ПЛИТКЕ и у пола;
- "box_with_cable" — подрозетник или отверстие, из которого торчит провод или кабель.
НЕ точки: уже установленные розетки и выключатели с накладкой или рамкой; крупное круглое отверстие под вытяжку; трубы, короба, плитка; торчащая полоска, проволока или кабель БЕЗ отверстия или коробки.

Пройди по фото по зонам и в каждой зоне отдельно проверь, нет ли там такой точки: верх-лево, верх-центр, верх-право, середина-лево, середина-центр, середина-право, низ-лево, низ-центр, низ-право. Обрати отдельное внимание на мелкие цветные кружки в плитке.

Формат:
{"zones":[{"zone":"верх-лево","points":[{"kind":"empty_box","where":"...","at":[y,x],"photo":1}]}],"unclear":["..."]}
at — центр предмета в координатах 0–1000 (y сверху вниз, x слева направо), photo — номер фото. Нет точек в зоне — пустой список. Один предмет записывай один раз.`;

function parseJson(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('Модель не вернула разбор фото в нужном формате');
  return JSON.parse(t.slice(a, b + 1));
}

const arr = (x) => (Array.isArray(x) ? x : []);
const pt = (x) => {
  const a = Array.isArray(x?.at) ? x.at.map(Number) : [];
  return a.length === 2 && a.every(Number.isFinite) ? { at: a, photo: int(x?.photo) } : {};
};

// Одинаковые предметы на одном фото ближе порога — это один и тот же предмет, посчитанный дважды.
const NEAR = 40; // в единицах 0–1000
export function dedupe(list) {
  const out = [];
  for (const item of list) {
    const dup = item.at && out.some((o) => o.at && o.photo === item.photo && Math.hypot(o.at[0] - item.at[0], o.at[1] - item.at[1]) < NEAR);
    if (!dup) out.push(item);
  }
  return out;
}
const str = (x) => String(x ?? '').trim().slice(0, 120);
const int = (x, min = 1) => Math.max(min, Math.round(Number(x) || min));

export function normalizeScan(raw = {}) {
  return {
    frames: dedupe(arr(raw.frames).map((f) => ({ sockets: int(f?.sockets), where: str(f?.where), ...pt(f) }))),
    switches: dedupe(arr(raw.switches).map((s) => ({ keys: int(s?.keys), where: str(s?.where), ...pt(s) }))),
    empty_points: dedupe(arr(raw.empty_points).map((p) => ({ kind: p?.kind === 'box_with_cable' ? 'box_with_cable' : 'empty_box', where: str(p?.where), ...pt(p) }))),
    openings: dedupe(arr(raw.openings).map((o) => ({ kind: o?.kind === 'hood_hole' ? 'hood_hole' : 'other', where: str(o?.where), ...pt(o) }))),
    unclear: arr(raw.unclear).map(str).filter(Boolean)
  };
}

async function runPass(prompt, images, hint) {
  const parts = images.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data.toString('base64') } }));
  parts.push({ text: hint ? `Пояснение пользователя: ${hint}` : 'Разбери фото.' });
  const data = await generate({
    systemInstruction: { parts: [{ text: prompt }] },
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json' }
  }, { model: process.env.GEMINI_VISION_MODEL || undefined });
  const text = (data.candidates?.[0]?.content?.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join('');
  return parseJson(text);
}

export async function scanSite(images, hint = '') {
  const passes = Number(process.env.SCAN_PASSES) || 2;
  // Проходы идут параллельно — общее время почти не растёт. Сбой второго не ломает разбор.
  const [main, extra] = await Promise.allSettled([
    runPass(PROMPT, images, hint),
    passes >= 2 ? runPass(PROMPT_POINTS, images, hint) : Promise.resolve(null)
  ]);
  if (main.status === 'rejected') throw main.reason;
  const raw = main.value;
  if (extra.status === 'rejected') console.warn('Второй проход разбора фото не удался:', extra.reason?.message);
  else if (extra.value) {
    const pts = arr(extra.value.zones).flatMap((z) => arr(z?.points));
    // Точки второго (узкого) прохода идут первыми; одинаковые места схлопываются при нормализации.
    raw.empty_points = [...pts, ...arr(raw.empty_points)];
    raw.unclear = [...arr(raw.unclear), ...arr(extra.value.unclear)];
  }
  return normalizeScan(raw);
}

const KIND = { empty_box: 'пустая коробка', box_with_cable: 'подрозетник с торчащим проводом' };
const where = (w) => (w ? ` — ${w}` : '');

export function scanTotals(scan) {
  const sockets = scan.frames.reduce((s, f) => s + f.sockets, 0);
  const bySize = {};
  for (const f of scan.frames) bySize[f.sockets] = (bySize[f.sockets] || 0) + 1;
  const multi = scan.frames.filter((f) => f.sockets > 1).map((f) => f.sockets);
  return { sockets, frames: scan.frames.length, bySize, multi, switches: scan.switches.length };
}

const SIZE_NAMES = { 1: 'одинарных', 2: 'двойных', 3: 'тройных', 4: 'четверных' };

// Сообщение пользователю: что увидено + вопросы ТОЛЬКО по тому, что без механизма.
export function scanMessage(scan) {
  const t = scanTotals(scan);
  const lines = ['Разобрал фото объекта.', ''];
  if (t.sockets) {
    const sizes = Object.entries(t.bySize).sort((a, b) => a[0] - b[0]).map(([n, c]) => `${SIZE_NAMES[n] || `по ${n} розеток`} ${c}`).join(', ');
    lines.push(`Установлено розеток: ${t.sockets} в ${t.frames} рамках (${sizes}).`);
    if (t.multi.length) lines.push(`Многопостовые рамки: ${t.multi.join(' и ')} — это ${t.multi.reduce((s, n) => s + n - 1, 0)} связок для перемычек.`);
  } else lines.push('Установленных розеток не вижу.');
  if (t.switches) lines.push(`Выключателей: ${t.switches}.`);
  if (scan.empty_points.length) {
    lines.push('', `Точки без механизма (${scan.empty_points.length}):`);
    scan.empty_points.forEach((p, i) => lines.push(`${i + 1}) ${KIND[p.kind]}${where(p.where)}`));
  } else lines.push('Точек без механизма не вижу.');
  const hood = scan.openings.filter((o) => o.kind === 'hood_hole');
  if (hood.length) lines.push('', `Круглое отверстие под вытяжку/вентиляцию: ${hood.map((o) => o.where || 'на стене').join('; ')} (в смету не добавлял — скажите «вытяжка», внесу).`);
  if (scan.unclear.length) lines.push('', `Неясно (не считал): ${scan.unclear.join('; ')}.`);

  lines.push('', 'Нажмите кнопку ниже, что вносим в смету. Остальное (шлейфы, что в пустых точках) считаю по умолчанию — поправите словами.');
  return lines.join('\n');
}

// Короткая справка для ИИ на следующих шагах диалога (после ответов пользователя).
export function scanForPrompt(scan, when) {
  const t = scanTotals(scan);
  const pts = scan.empty_points.map((p, i) => `${i + 1}) ${KIND[p.kind]}${where(p.where)}`).join('; ') || 'нет';
  return `Фото от ${when}: розеток ${t.sockets} в ${t.frames} рамках${t.multi.length ? ` (многопостовые: ${t.multi.join(', ')})` : ''}; выключателей ${t.switches}; точки без механизма: ${pts}; отверстий под вытяжку: ${scan.openings.filter((o) => o.kind === 'hood_hole').length}.`;
}
