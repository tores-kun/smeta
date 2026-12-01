import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.GEMINI_API_KEY = 'test';
process.env.GEMINI_MODEL = 'gemini-2.5-flash';
const { generate, pickNewest } = await import('../src/llm/gemini.js');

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
