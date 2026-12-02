// Пул API-ключей: работаем на одном ключе, пока он живой; ключ исчерпал лимит или не принят — уходит на паузу,
// переключаемся на соседний. Пауза привязана к паре «ключ + слот» (у Gemini лимиты считаются по модели).

export const mask = (k) => (k.length > 10 ? `${k.slice(0, 4)}…${k.slice(-4)}` : '…');

// «key1, key2;key3\nkey4» → ['key1', ...] без пустых и повторов.
export function parseKeys(...values) {
  const out = [];
  for (const v of values) for (const k of String(v || '').split(/[\s,;]+/)) if (k && !out.includes(k)) out.push(k);
  return out;
}

// На сколько ставить ключ на паузу по ответу провайдера. kind: 'quota' | 'invalid' | null (ключ ни при чём).
export function classifyFailure(status, text = '') {
  const t = String(text);
  if (status === 401 || status === 403 || /API key not valid|API_KEY_INVALID|invalid api key|PERMISSION_DENIED/i.test(t)) {
    return { kind: 'invalid', ms: 60 * 60 * 1000 };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|rate limit/i.test(t)) {
    if (/per ?day|perday|daily|PerDay/i.test(t)) return { kind: 'quota', ms: 60 * 60 * 1000 }; // суточный — перепроверим через час
    const m = t.match(/retryDelay"?\s*:\s*"?(\d+(?:\.\d+)?)s/i) || t.match(/retry[- ]after"?\s*[:=]\s*"?(\d+)/i);
    return { kind: 'quota', ms: m ? (Math.ceil(Number(m[1])) + 1) * 1000 : 60 * 1000 };
  }
  return null;
}

export class KeyPool {
  constructor(getKeys, { now = Date.now, name = 'API' } = {}) {
    this.getKeys = getKeys;
    this.now = now;
    this.name = name;
    this.current = null;
    this.cool = new Map(); // `${key}|${slot}` → { until, kind }
  }

  keys() { return this.getKeys(); }

  reset() { this.cool.clear(); this.current = null; }

  isCool(key, slot) {
    const c = this.cool.get(`${key}|${slot}`);
    if (!c) return false;
    if (c.until <= this.now()) { this.cool.delete(`${key}|${slot}`); return false; }
    return true;
  }

  // Ключи в порядке попыток: сначала текущий («липкий»), затем соседние; ключи на паузе пропускаем.
  order(slot) {
    const keys = this.keys();
    if (!keys.length) return [];
    const start = Math.max(0, keys.indexOf(this.current));
    const rotated = [...keys.slice(start), ...keys.slice(0, start)];
    return rotated.filter((k) => !this.isCool(k, slot));
  }

  ok(key) { this.current = key; }

  fail(key, slot, { kind, ms }) {
    this.cool.set(`${key}|${slot}`, { until: this.now() + ms, kind });
    const keys = this.keys();
    // «Соседний» — следующий по кругу после отказавшего.
    const i = keys.indexOf(key);
    const next = [...keys.slice(i + 1), ...keys.slice(0, Math.max(i, 0))].find((k) => k !== key && !this.isCool(k, slot));
    console.warn(`${this.name}: ключ ${mask(key)} ${kind === 'invalid' ? 'не принят' : 'исчерпал лимит'} (${slot}), пауза ${Math.round(ms / 60000) || '<1'} мин; ${next ? `переключаюсь на ${mask(next)}` : 'свободных ключей нет'}`);
    if (next) this.current = next;
  }

  // Для команды /keys: состояние каждого ключа (без самих ключей).
  status() {
    return this.keys().map((k) => {
      const pauses = [...this.cool.entries()].filter(([id, c]) => id.startsWith(`${k}|`) && c.until > this.now())
        .map(([id, c]) => ({ slot: id.slice(k.length + 1), minutes: Math.ceil((c.until - this.now()) / 60000), kind: c.kind }));
      return { key: mask(k), current: k === this.current, pauses };
    });
  }
}
