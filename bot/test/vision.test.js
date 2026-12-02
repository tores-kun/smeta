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

// ---------- два прохода разбора фото ----------
process.env.GEMINI_API_KEY = 'test';
const { scanSite } = await import('../src/vision.js');

const reply = (obj) => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }) });
// Подставной Gemini различает проход по тексту системной инструкции.
function mockPasses({ main, extra, extraFails = false }) {
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    const sys = JSON.parse(opts.body).systemInstruction.parts[0].text;
    const isExtra = sys.includes('ТОЛЬКО точки без механизма');
    calls.push(isExtra ? 'extra' : 'main');
    if (isExtra) return extraFails ? { ok: false, status: 400, text: async () => 'bad' } : reply(extra);
    return reply(main);
  };
  return calls;
}
const img = [{ mimeType: 'image/jpeg', data: Buffer.from('x') }];
const mainScan = {
  frames: [{ sockets: 1, at: [100, 100], photo: 1 }, { sockets: 2, at: [700, 100], photo: 1 }],
  empty_points: [{ kind: 'box_with_cable', where: 'у пола', at: [920, 400], photo: 1 }]   // зелёную коробку основной проход пропустил
};
const extraScan = {
  zones: [
    { zone: 'середина-право', points: [{ kind: 'empty_box', where: 'зелёная коробка в плитке справа', at: [650, 780], photo: 1 }] },
    { zone: 'низ-центр', points: [{ kind: 'box_with_cable', where: 'у пола по центру', at: [925, 405], photo: 1 }] },
    { zone: 'верх-лево', points: [] }
  ],
  unclear: ['изогнутая полоска слева']
};

test('два прохода: мелкая коробка из узкого прохода добавляется, одну и ту же точку не считаем дважды', async () => {
  delete process.env.SCAN_PASSES;
  const calls = mockPasses({ main: mainScan, extra: extraScan });
  const scan = await scanSite(img);
  assert.deepEqual(calls.sort(), ['extra', 'main']);
  assert.equal(scan.empty_points.length, 2);                       // зелёная коробка + подрозетник у пола (дубль схлопнут)
  assert.ok(scan.empty_points.some((p) => p.kind === 'empty_box' && /зелёная/.test(p.where)));
  assert.equal(scan.frames.length, 2);
  assert.deepEqual(scan.unclear, ['изогнутая полоска слева']);
});

test('второй проход упал — разбор всё равно возвращается по основному', async () => {
  delete process.env.SCAN_PASSES;
  mockPasses({ main: mainScan, extra: {}, extraFails: true });
  const scan = await scanSite(img);
  assert.equal(scan.empty_points.length, 1);
  assert.equal(scan.frames.length, 2);
});

test('SCAN_PASSES=1 — второй проход не делается (экономия лимита)', async () => {
  process.env.SCAN_PASSES = '1';
  const calls = mockPasses({ main: mainScan, extra: extraScan });
  await scanSite(img);
  assert.deepEqual(calls, ['main']);
  delete process.env.SCAN_PASSES;
});
