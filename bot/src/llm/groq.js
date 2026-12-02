// Распознавание речи: Groq Whisper (бесплатный уровень), русский язык. Ключей может быть несколько.
import { KeyPool, parseKeys, classifyFailure } from '../keys.js';

const pool = new KeyPool(() => parseKeys(process.env.GROQ_API_KEYS, process.env.GROQ_API_KEY), { name: 'Groq' });
export const hasGroqKeys = () => pool.keys().length > 0;
export const groqKeyStatus = () => pool.status();

async function once(key, buf, hint) {
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'audio/ogg' }), 'voice.ogg');
  form.append('model', process.env.GROQ_STT_MODEL || 'whisper-large-v3');
  form.append('language', 'ru');
  form.append('temperature', '0');
  form.append('response_format', 'json');
  // Подсказка со словарём из прайса заметно снижает ошибки в профессиональных терминах.
  form.append('prompt', hint.slice(0, 300));
  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    const retryAfter = res.headers?.get?.('retry-after');
    throw Object.assign(new Error(`Groq ${res.status}: ${text}${retryAfter ? ` retry-after: ${retryAfter}` : ''}`), { status: res.status });
  }
  return ((await res.json()).text || '').trim();
}

export async function transcribeWithGroq(buf, hint) {
  const candidates = pool.order('stt');
  if (!pool.keys().length) throw new Error('Не задан GROQ_API_KEY (или GROQ_API_KEYS)');
  if (!candidates.length) throw Object.assign(new Error('Groq 429: все ключи на паузе (лимит исчерпан)'), { status: 429 });
  let lastErr;
  for (const key of candidates) {
    try {
      const text = await once(key, buf, hint);
      pool.ok(key);
      return text;
    } catch (e) {
      lastErr = e;
      const f = classifyFailure(e.status, e.message);
      if (!f) throw e;
      pool.fail(key, 'stt', f);
    }
  }
  throw lastErr;
}
