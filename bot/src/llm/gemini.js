// Тонкий клиент Gemini REST (generateContent) без SDK: текст, картинки, аудио и вызов функций.
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MODEL = () => process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const FALLBACK = () => process.env.GEMINI_FALLBACK_MODEL || 'gemini-2.5-flash-lite';

async function call(model, body) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('Не задан GEMINI_API_KEY');
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${BASE}/${model}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body)
    });
    if (res.ok) return res.json();
    const text = await res.text();
    lastErr = Object.assign(new Error(`Gemini ${res.status}: ${text.slice(0, 300)}`), { status: res.status });
    if (![429, 500, 503].includes(res.status)) throw lastErr;
    await sleep(1500 * (attempt + 1));
  }
  throw lastErr;
}

// При перегрузке/лимите основной модели пробуем запасную (она обычно легче и с отдельным лимитом).
export async function generate(body) {
  try {
    return await call(MODEL(), body);
  } catch (e) {
    if ([429, 500, 503].includes(e.status) && FALLBACK() && FALLBACK() !== MODEL()) return call(FALLBACK(), body);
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
