import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test';
process.env.GEMINI_MODEL = 'gemini-2.5-flash';
const { generate, pickNewest, resetKeys, keyStatus } = await import('../src/llm/gemini.js');
test.beforeEach(() => resetKeys());

const M = (name) => ({ name: `models/${name}`, supportedGenerationMethods: ['generateContent'] });

test('pickNewest: самая новая стабильная flash, без preview/lite/image', () => {
  const list = [M('gemini-2.5-flash'), M('gemini-3.8-flash'), M('gemini-3.8-flash-lite'), M('gemini-4.0-flash-preview'),
    M('gemini-3.8-flash-image'), M('gemini-3.1-flash'), { name: 'models/gemini-9-flash', supportedGenerationMethods: ['embedContent'] }];
  assert.equal(pickNewest(list, false), 'gemini-3.8-flash');
  assert.equal(pickNewest(list, true), 'gemini-3.8-flash-lite');
});

test('generate: при 404 «модель недоступна» сам находит новую и повторяет запрос', async () => {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    if (String(url).includes('gemini-2.5-flash:generateContent'))
      return { ok: false, status: 404, text: async () => 'no longer available to new users' };
    if (String(url).includes('/models?pageSize'))
      return { ok: true, json: async () => ({ models: [M('gemini-2.5-flash'), M('gemini-3.8-flash')] }) };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) };
  };
  const r = await generate({ contents: [] });
  assert.equal(r.candidates[0].content.parts[0].text, 'ok');
  assert.ok(urls.some((u) => u.includes('gemini-3.8-flash:generateContent')));
  // повторный запрос сразу идёт на найденную модель, без нового 404
  urls.length = 0;
  await generate({ contents: [] });
  assert.equal(urls.length, 1);
  assert.match(urls[0], /gemini-3\.8-flash:generateContent/);
});

test('generate: 429 на основной модели — без ожидания переходим на найденную flash-lite', async () => {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    if (/gemini-3\.8-flash:generateContent/.test(String(url)))
      return { ok: false, status: 429, text: async () => 'RESOURCE_EXHAUSTED' };
    if (String(url).includes('/models?pageSize'))
      return { ok: true, json: async () => ({ models: [M('gemini-3.8-flash'), M('gemini-3.5-flash-lite'), M('gemini-3.1-flash-lite')] }) };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'lite-ok' }] } }] }) };
  };
  const t0 = Date.now();
  const r = await generate({ contents: [] });
  assert.equal(r.candidates[0].content.parts[0].text, 'lite-ok');
  assert.ok(urls.some((u) => u.includes('gemini-3.5-flash-lite:generateContent')));
  assert.ok(Date.now() - t0 < 1000, 'не должно быть пауз на повторы при 429');
});

test('generate: если основная модель — lite и она недоступна, замена ищется среди lite', async () => {
  const prev = process.env.GEMINI_MODEL;
  process.env.GEMINI_MODEL = 'gemini-2.5-flash-lite';
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    if (String(url).includes('gemini-2.5-flash-lite:generateContent'))
      return { ok: false, status: 404, text: async () => 'no longer available to new users' };
    if (String(url).includes('/models?pageSize'))
      return { ok: true, json: async () => ({ models: [M('gemini-2.5-flash-lite'), M('gemini-3.8-flash'), M('gemini-3.5-flash-lite')] }) };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) };
  };
  try {
    await generate({ contents: [] });
    assert.ok(urls.some((u) => /gemini-3\.5-flash-lite:generateContent/.test(u)));
    assert.ok(!urls.some((u) => /gemini-3\.8-flash:generateContent/.test(u)));
  } finally {
    process.env.GEMINI_MODEL = prev;
  }
});

test('generate: можно указать модель для конкретного вызова (разбор фото)', async () => {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) };
  };
  await generate({ contents: [] }, { model: 'gemini-4-hydrogen' });
  assert.match(urls[0], /gemini-4-hydrogen:generateContent/);
});

test('таймаут: зависший запрос обрывается и без пауз переключается на запасную модель', async () => {
  const prevT = process.env.GEMINI_TIMEOUT_MS;
  const prevM = process.env.GEMINI_MODEL;
  process.env.GEMINI_TIMEOUT_MS = '80';
  process.env.GEMINI_MODEL = 'gemini-3.8-flash';
  const urls = [];
  globalThis.fetch = (url, opts = {}) => {
    const u = String(url);
    urls.push(u);
    if (/gemini-3\.8-flash:generateContent/.test(u)) {
      // зависает, пока не сработает AbortSignal.timeout
      return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))));
    }
    if (u.includes('/models?pageSize')) return Promise.resolve({ ok: true, json: async () => ({ models: [M('gemini-3.8-flash'), M('gemini-3.5-flash-lite')] }) });
    return Promise.resolve({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'быстро' }] } }] }) });
  };
  const keepAlive = setTimeout(() => {}, 5000); // AbortSignal.timeout не держит процесс — в тесте держим сами
  try {
    const t0 = Date.now();
    const r = await generate({ contents: [] });
    assert.equal(r.candidates[0].content.parts[0].text, 'быстро');
    assert.ok(urls.some((u) => /gemini-3\.5-flash-lite:generateContent/.test(u)));
    assert.equal(urls.filter((u) => /gemini-3\.8-flash:generateContent/.test(u)).length, 1, 'медленную модель не повторяем');
    assert.ok(Date.now() - t0 < 1500);
  } finally {
    clearTimeout(keepAlive);
    process.env.GEMINI_TIMEOUT_MS = prevT ?? '';
    if (prevT === undefined) delete process.env.GEMINI_TIMEOUT_MS;
    process.env.GEMINI_MODEL = prevM;
    if (prevM === undefined) delete process.env.GEMINI_MODEL;
  }
});

// ---------- несколько ключей ----------
const okBody = (text = 'ok') => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
const quota = { ok: false, status: 429, text: async () => 'RESOURCE_EXHAUSTED' };

async function withKeys(keys, fn) {
  const prev = { k: process.env.GEMINI_API_KEYS, s: process.env.GEMINI_API_KEY, m: process.env.GEMINI_MODEL };
  process.env.GEMINI_API_KEYS = keys;
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_MODEL = 'gemini-3.8-flash';
  try { await fn(); } finally {
    for (const [name, v] of [['GEMINI_API_KEYS', prev.k], ['GEMINI_API_KEY', prev.s], ['GEMINI_MODEL', prev.m]]) {
      if (v === undefined) delete process.env[name]; else process.env[name] = v;
    }
  }
}

test('несколько ключей: первый исчерпан (429) — запрос уходит на второй и это запоминается', async () => {
  await withKeys('key-A, key-B', async () => {
    const used = [];
    globalThis.fetch = async (url, opts) => {
      const k = opts.headers['x-goog-api-key'];
      used.push(k);
      return k === 'key-A' ? quota : okBody('от B');
    };
    const r = await generate({ contents: [] });
    assert.equal(r.candidates[0].content.parts[0].text, 'от B');
    assert.deepEqual(used, ['key-A', 'key-B']);
    // следующий запрос сразу идёт на B, к A не возвращаемся, пока тот на паузе
    used.length = 0;
    await generate({ contents: [] });
    assert.deepEqual(used, ['key-B']);
    const st = keyStatus();
    assert.equal(st[0].pauses[0].slot, 'gemini-3.8-flash');
    assert.equal(st[1].current, true);
  });
});

test('несколько ключей: неверный ключ (401) пропускается, остальные работают', async () => {
  await withKeys('bad-key, good-key', async () => {
    const used = [];
    globalThis.fetch = async (url, opts) => {
      const k = opts.headers['x-goog-api-key'];
      used.push(k);
      return k === 'bad-key' ? { ok: false, status: 400, text: async () => 'API key not valid. Please pass a valid API key.' } : okBody();
    };
    await generate({ contents: [] });
    assert.deepEqual(used, ['bad-key', 'good-key']);
  });
});

test('несколько ключей: все исчерпаны на основной модели — работает запасная flash-lite (лимиты по моделям раздельные)', async () => {
  await withKeys('key-A, key-B', async () => {
    const used = [];
    globalThis.fetch = async (url, opts) => {
      const u = String(url);
      used.push(`${/lite/.test(u) ? 'lite' : /pageSize/.test(u) ? 'list' : 'main'}:${opts.headers['x-goog-api-key']}`);
      if (/pageSize/.test(u)) return { ok: true, json: async () => ({ models: [M('gemini-3.8-flash'), M('gemini-3.5-flash-lite')] }) };
      if (/lite:generateContent|lite-?\w*:generateContent/.test(u) || /flash-lite:generateContent/.test(u)) return okBody('lite');
      return quota;
    };
    const r = await generate({ contents: [] });
    assert.equal(r.candidates[0].content.parts[0].text, 'lite');
    assert.ok(used.includes('main:key-A') && used.includes('main:key-B'), 'оба ключа пробовались на основной модели');
    assert.ok(used.some((x) => x.startsWith('lite:')));
  });
});

test('несколько ключей: все на паузе и запасной нет — понятная ошибка без лишних запросов', async () => {
  await withKeys('only-key', async () => {
    let calls = 0;
    globalThis.fetch = async (url) => {
      calls++;
      if (/pageSize/.test(String(url))) return { ok: true, json: async () => ({ models: [] }) };
      return quota;
    };
    await assert.rejects(generate({ contents: [] }), (e) => e.status === 429);
    const before = calls;
    await assert.rejects(generate({ contents: [] }), (e) => e.status === 429 && /все ключи на паузе|429/.test(e.message));
    assert.ok(calls - before <= 1, 'ключ на паузе — к основной модели не обращаемся повторно');
  });
});
