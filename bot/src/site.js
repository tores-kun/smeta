// Внесение разбора фото в смету одной кнопкой (без вопросов): считает код, без участия ИИ.
import * as E from './estimate.js';
import { scanTotals } from './vision.js';

const MODE_TEXT = { done: 'уже сделано', todo: 'нужно смонтировать' };

/**
 * mode 'done' — вносим то, что уже установлено (розетки + выключатели);
 * mode 'todo' — вносим то, что предстоит смонтировать (точки без механизма — по умолчанию розетки).
 * Допущения: все розетки — шлейфы (по 3 гильзы), перемычки — по рамкам, остальное по сохранённым нормам.
 */
export function applySiteScan(user, mode) {
  const scan = user.siteScan?.scan;
  if (!scan) return { ok: false, text: 'Нет разбора фото. Пришлите фото объекта.' };
  if (user.siteScan.applied) {
    return { ok: false, text: `Это фото уже внесено как «${MODE_TEXT[user.siteScan.applied]}». Отмените кнопкой «↩️ Отменить» или поправьте словами.` };
  }
  const t = scanTotals(scan);
  const done = mode === 'done';
  const sockets = done ? t.sockets : scan.empty_points.length;
  const switches = done ? t.switches : 0;
  const points = sockets + switches;
  if (!points) return { ok: false, text: done ? 'Установленных розеток и выключателей на фото нет.' : 'Точек без механизма на фото нет — вносить нечего.' };

  const est = E.ensureActive(user);
  const before = E.snapshot(est);
  const had = est.quantities['3.3'] || 0;
  E.addQty(user, est, '3.3', points);
  const cons = E.addConsumables(user, est,
    { sockets, sockets_loop: sockets, switches, multi_frames: done ? t.multi : [] }, { additive: true });
  user.siteScan.applied = mode;

  const lines = [`Внёс (${MODE_TEXT[mode]}):`, `— Монтаж розеток и выключателей (3.3): ${points} шт.`];
  if (had > 0) lines.push(`⚠️ В этой смете уже было ${had} шт. по 3.3 — добавил поверх (всего ${E.activeEstimate(user).quantities['3.3']}). Если это дубль, нажмите «↩️ Отменить» и начните новую смету (/new).`);
  if (cons.ok) {
    lines.push('— Расходники по вашим нормам: ' + cons.applied.map((l) => `${l.name.split(' (')[0].toLowerCase()} ${l.from_norms}`).join(', '));
  }
  lines.push('', `Допущения: все розетки считал шлейфами${done ? '' : ', пустые точки — розетками'}. Если иначе — просто напишите («шлейфов 5», «в точке 2 выключатель»).`);
  if (cons.ok && cons.price_missing) lines.push(`Цена не задана: ${cons.price_missing.map((x) => x.name.split(' (')[0].toLowerCase()).join(', ')} — напишите, например, «гильза 1 рубль».`);
  const t2 = E.totals(user, est);
  return {
    ok: true,
    text: lines.join('\n') + `\n\n💰 Итого: ${E.fmt(t2.total)} ${E.CURRENCY} · ${t2.count} поз.`,
    undo: () => E.restore(est, before),
    note: `Пользователь нажал кнопку «${MODE_TEXT[mode]}»: внесено монтаж 3.3 × ${points} и расходники по нормам (допущение: все розетки — шлейфы).`
  };
}
