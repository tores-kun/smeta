// Разбор фото объекта отдельным строгим шагом: модель только ОПИСЫВАЕТ увиденное (JSON),
// а сообщение и вопросы пользователю формирует код — так нельзя «спросить про установленную розетку».
import { generate } from './llm/gemini.js';

const PROMPT = `Ты разбираешь фото электромонтажа на объекте. Верни ТОЛЬКО JSON без пояснений и без markdown.

Формат:
{"frames":[{"sockets":1,"where":"..."}],
 "switches":[{"keys":1,"where":"..."}],
 "empty_points":[{"kind":"empty_box","where":"..."}],
 "openings":[{"kind":"hood_hole","where":"..."}],
 "unclear":["..."]}

Определения (строго):
- УСТАНОВЛЕННАЯ розетка или выключатель — на стене виден лицевой механизм: накладка/рамка с гнёздами или клавишей. Только такие идут в frames и switches. Они НЕ «точки без механизма».
- Рамка с несколькими розетками (двойная, тройная и т.д.) — ОДНА запись в frames, sockets = число розеток в рамке (двойная = 2).
- Точка без механизма: лицевой накладки нет, но есть подрозетник или отверстие в стене. kind: "empty_box" — пустая монтажная коробка (в том числе цветная, в плитке или в стене); "box_with_cable" — подрозетник или отверстие, из которого торчит провод или кабель.
- openings: крупные круглые отверстия под вытяжку или вентиляцию (kind "hood_hole"), прочие отверстия (kind "other").
- Трубы, короба, плитка, мебель, инструмент, изогнутые металлические полоски без явного кабеля — НЕ точки. Если сомневаешься, что это, добавь в unclear, а не в empty_points.
- "where" — коротко, где на фото (например "вверху слева", "у пола, слева от розетки", "справа в плитке").
- Каждый предмет считай ОДИН раз. Если фото несколько, не считай дважды одну и ту же стену.
- Нечего перечислить — пустой список.`;

function parseJson(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('Модель не вернула разбор фото в нужном формате');
  return JSON.parse(t.slice(a, b + 1));
}

const arr = (x) => (Array.isArray(x) ? x : []);
const str = (x) => String(x ?? '').trim().slice(0, 120);
const int = (x, min = 1) => Math.max(min, Math.round(Number(x) || min));

export function normalizeScan(raw = {}) {
  return {
    frames: arr(raw.frames).map((f) => ({ sockets: int(f?.sockets), where: str(f?.where) })),
    switches: arr(raw.switches).map((s) => ({ keys: int(s?.keys), where: str(s?.where) })),
    empty_points: arr(raw.empty_points).map((p) => ({ kind: p?.kind === 'box_with_cable' ? 'box_with_cable' : 'empty_box', where: str(p?.where) })),
    openings: arr(raw.openings).map((o) => ({ kind: o?.kind === 'hood_hole' ? 'hood_hole' : 'other', where: str(o?.where) })),
    unclear: arr(raw.unclear).map(str).filter(Boolean)
  };
}

export async function scanSite(images, hint = '') {
  const parts = images.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data.toString('base64') } }));
  parts.push({ text: hint ? `Пояснение пользователя: ${hint}` : 'Разбери фото.' });
  const data = await generate({
    systemInstruction: { parts: [{ text: PROMPT }] },
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json' }
  });
  const text = (data.candidates?.[0]?.content?.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join('');
  return normalizeScan(parseJson(text));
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
  if (hood.length) lines.push('', `Круглое отверстие под вытяжку/вентиляцию: ${hood.map((o) => o.where || 'на стене').join('; ')}.`);
  if (scan.unclear.length) lines.push('', `Неясно (не считал): ${scan.unclear.join('; ')}.`);

  lines.push('', 'Уточните:', '— Это уже выполнено (для расчёта сделанного) или нужно смонтировать?');
  if (scan.empty_points.length) lines.push(`— Что ставим в точки без механизма (1–${scan.empty_points.length}): розетка (одинарная или в рамку с соседней), выключатель, ТВ/интернет, свет или ничего?`);
  if (hood.length) lines.push('— Вытяжку ставим? Какую: кухонная (8.4) или в ванной (8.8)?');
  lines.push('— Сколько из розеток со шлейфом (приходят два кабеля)? У крайней на линии один кабель — гильз нет.');
  lines.push('— Верно посчитал? Если ошибся, поправьте.');
  return lines.join('\n');
}

// Короткая справка для ИИ на следующих шагах диалога (после ответов пользователя).
export function scanForPrompt(scan, when) {
  const t = scanTotals(scan);
  const pts = scan.empty_points.map((p, i) => `${i + 1}) ${KIND[p.kind]}${where(p.where)}`).join('; ') || 'нет';
  return `Фото от ${when}: розеток ${t.sockets} в ${t.frames} рамках${t.multi.length ? ` (многопостовые: ${t.multi.join(', ')})` : ''}; выключателей ${t.switches}; точки без механизма: ${pts}; отверстий под вытяжку: ${scan.openings.filter((o) => o.kind === 'hood_hole').length}.`;
}
