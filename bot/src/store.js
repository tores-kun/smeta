// Хранилище: один JSON-файл на пользователя (прайс, сметы, активная смета).
// Запись атомарная (tmp + rename), обработка одного пользователя идёт строго по очереди.
import fs from 'node:fs';
import path from 'node:path';
import { defaultPriceData, mergeNewDefaultItems } from './catalog.js';

const DATA_DIR = path.resolve(process.env.DATA_DIR || './data', 'users');
fs.mkdirSync(DATA_DIR, { recursive: true });

const cache = new Map();
const queues = new Map();

const fileOf = (id) => path.join(DATA_DIR, `${String(id).replace(/\D/g, '')}.json`);

export function loadUser(id) {
  if (cache.has(id)) return cache.get(id);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // битый/нечитаемый файл не должен превращаться в пустого пользователя
    data = { priceData: defaultPriceData(), estimates: {}, activeId: null };
  }
  if (mergeNewDefaultItems(data.priceData)) saveUser(id, data);
  cache.set(id, data);
  return data;
}

export function saveUser(id, data = cache.get(id)) {
  const f = fileOf(id);
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, f);
}

// Выполняет fn строго после предыдущих задач этого пользователя.
export function serial(id, fn) {
  const prev = queues.get(id) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  queues.set(id, next);
  return next;
}
