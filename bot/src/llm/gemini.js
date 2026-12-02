import { KeyPool, parseKeys, classifyFailure } from '../keys.js';

// Тонкий клиент Gemini REST (generateContent) без SDK: текст, картинки, аудио и вызов функций.
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MODEL = () => process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const FALLBACK = () => process.env.GEMINI_FALLBACK_MODEL || '';

// Модель, найденная автоматически, когда заданная вернула 404 («больше недоступна»).
const found = { main: null, lite: null };

// Ключей может быть несколько: GEMINI_API_KEYS="k1,k2,k3" (и/или GEMINI_API_KEY).
const pool = new KeyPool(() => parseKeys(process.env.GEMINI_API_KEYS, process.env.GEMINI_API_KEY), { name: 'Gemini' });
export const keyStatus = () => pool.status();
export const resetKeys = () => pool.reset(); // для тестов
const anyKey = () => pool.order('*')[0] || pool.keys()[0];

// Вызов модели с перебором ключей: ключ исчерпал лимит/не принят — уходит на паузу, берём соседний.
async function call(model, body) {
  if (!pool.keys().length) throw new Error('Не задан GEMINI_API_KEY (или GEMINI_API_KEYS)');
  const candidates = pool.order(model);
  if (!candidates.length) {
    throw Object.assign(new Error(`Gemini 429 (${model}): все ключи на паузе (лимит исчерпан), попробуйте позже`), { status: 429 });
  }
  let lastErr;
  for (const key of candidates) {
    try {
      const out = await callWithKey(key, model, body);
      pool.ok(key);
      return out;
    } catch (e) {
      lastErr = e;
      const f = classifyFailure(e.status, e.message);
      if (!f) throw e;                // не про ключ (404, 504, 400…) — переключаться бессмысленно
      pool.fail(key, model, f);       // ключ на паузу, пробуем следующий
    }
  }
  throw lastErr;
}

async function callWithKey(key, model, body) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ms = Number(process.env.GEMINI_TIMEOUT_MS) || 60000;
    const t0 = Date.now();
    let res;
    try {
      res = await fetch(`${BASE}/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ms)
      });
    } catch (e) {
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        // Медленную модель на тех же условиях не повторяем — сразу пробуем запасную.
        throw Object.assign(new Error(`Gemini (${model}): нет ответа за ${Math.round(ms / 1000)} с`), { status: 504 });
      }
      throw e;
    }
    const took = Date.now() - t0;
    if (took > 10000) console.warn(`Gemini ${model}: медленный ответ ${took} мс`);
    if (res.ok) return res.json();
    const text = await res.text();
    lastErr = Object.assign(new Error(`Gemini ${res.status} (${model}): ${text.slice(0, 300)}`), { status: res.status });
    // 429 (лимит) не повторяем на той же модели: минуты/сутки не пройдут за секунды — сразу пробуем запасную.
    if (![500, 503].includes(res.status)) throw lastErr;
    await sleep(1500 * (attempt + 1));
  }
  throw lastErr;
}

// Названия моделей Google меняет часто. Берём из списка самую новую стабильную flash (или flash-lite).
export function pickNewest(models, lite) {
  const bad = /(preview|exp|image|tts|live|audio|embed|thinking|vision|robotics|computer|native)/;
  const cands = models
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => m.name.replace(/^models\//, ''))
    .map((name) => ({ name, m: name.match(/^gemini-(\d+(?:\.\d+)?)-flash(-lite)?(?:-(\d+))?$/) }))
    .filter((x) => x.m && !bad.test(x.name) && !!x.m[2] === lite)
    .map((x) => ({ name: x.name, ver: parseFloat(x.m[1]), rev: parseInt(x.m[3] || '0', 10) }))
    .sort((a, b) => b.ver - a.ver || b.rev - a.rev);
  return cands[0]?.name || null;
}

async function discover(lite) {
  const slot = lite ? 'lite' : 'main';
  if (found[slot]) return found[slot];
  const res = await fetch(`${BASE}?pageSize=200`, { headers: { 'x-goog-api-key': anyKey() }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) return null;
  const name = pickNewest((await res.json()).models || [], lite);
  if (name) {
    found[slot] = name;
    console.warn(`Gemini: заданная модель недоступна, автоматически выбрана ${name}. Впишите её в GEMINI_MODEL в .env.`);
  }
  return name;
}

// Замена запоминается ПО ЗАПРОШЕННОЙ модели: «gemini-2.5-flash → gemini-3.8-flash» не должна подменять другие модели.
const swapped = new Map();

async function callWithDiscovery(model, body) {
  // Замену ищем в том же «классе», что и заданная модель: lite → lite, иначе обычная flash.
  const lite = /lite/i.test(model);
  const cached = swapped.get(model);
  try {
    return await call(cached || model, body);
  } catch (e) {
    if (e.status !== 404 || cached) throw e;
    const alt = await discover(lite);
    if (!alt || alt === model) throw e;
    swapped.set(model, alt);
    return call(alt, body);
  }
}

// При перегрузке/лимите основной модели пробуем запасную (если задана или найдена как flash-lite).
export async function generate(body, { model } = {}) {
  const primary = model || MODEL();
  try {
    return await callWithDiscovery(primary, body);
  } catch (e) {
    if (![429, 500, 503, 504].includes(e.status)) throw e;
    const fb = FALLBACK();
    if (fb && fb !== primary) return callWithDiscovery(fb, body);
    const lite = await discover(true).catch(() => null);
    if (lite) return call(lite, body);
    throw e;
  }
}

// Распознавание речи через Gemini (запасной вариант, если нет ключа Groq).
export async function transcribeWithGemini(buf, mimeType, hint) {
  const data = await generate({
    contents: [{ role: 'user', parts: [
      { text: `Дословно расшифруй русскую речь электрика. Только текст, без комментариев. Возможные слова: ${hint}` },
      { inlineData: { mimeType, data: buf.toString('base64') } }
    ] }],
    generationConfig: { temperature: 0 }
  });
  return (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
}
