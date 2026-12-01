// Загружает прайс (data.js) и комбо (combos.js) из корня репозитория — те же файлы, что у PWA.
// Они написаны как браузерные скрипты (const ... на верхнем уровне), поэтому исполняем их в vm.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function loadGlobals(file, names) {
  const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const ctx = vm.createContext({});
  vm.runInContext(`${code}\nthis.__out = {${names.join(',')}};`, ctx, { filename: file });
  return ctx.__out;
}

const { DEFAULT_PRICE_DATA } = loadGlobals('data.js', ['DEFAULT_PRICE_DATA']);
const { DEFAULT_COMBOS } = loadGlobals('combos.js', ['DEFAULT_COMBOS']);

const clone = (x) => JSON.parse(JSON.stringify(x));

export const defaultPriceData = () => clone(DEFAULT_PRICE_DATA);
export const defaultCombos = () => clone(DEFAULT_COMBOS);

// Портировано из app.js: подтягивает в сохранённый прайс новые позиции из встроенного,
// не трогая правки цен и собственные позиции пользователя.
export function mergeNewDefaultItems(stored) {
  let changed = false;
  DEFAULT_PRICE_DATA.categories.forEach((defCat) => {
    const cat = stored.categories.find((c) => c.id === defCat.id);
    if (!cat) {
      stored.categories.push(clone(defCat));
      changed = true;
      return;
    }
    defCat.items.forEach((defItem) => {
      if (!cat.items.some((i) => i.code === defItem.code)) {
        cat.items.push(clone(defItem));
        changed = true;
      }
    });
  });
  return changed;
}

export function findItem(priceData, code) {
  for (const cat of priceData.categories) {
    const item = cat.items.find((i) => i.code === code);
    if (item) return { cat, item };
  }
  return null;
}
