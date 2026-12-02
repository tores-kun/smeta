// Распознавание речи: Groq Whisper (бесплатный уровень), русский язык.
export async function transcribeWithGroq(buf, hint) {
  const key = process.env.GROQ_API_KEY;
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
  if (!res.ok) throw new Error(`Groq ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return ((await res.json()).text || '').trim();
}
