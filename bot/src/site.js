// Внесение разбора фото в смету одной кнопкой (без вопросов): считает код, без участия ИИ.
import * as E from './estimate.js';
import { scanTotals } from './vision.js';

// ---------- защита от повторного внесения того же фото ----------

const NEAR = 60; // допуск по координатам (шкала 0–1000)

function sceneSig(scan) {
  const t = scanTotals(scan);
  return `${t.sockets}|${t.frames}|${t.switches}|${scan.empty_points.length}`;
}

function scenePoints(scan) {
  return [...scan.frames, ...scan.switches, ...scan.empty_points].filter((x) => x.at).map((x) => [x.at[0], x.at[1], x.photo || 1]);
}

function overlap(a, b) {
  if (a.length < 3 || b.length < 3) return 0;
  const matched = a.filter((p) => b.some((q) => q[2] === p[2] && Math.hypot(p[0] - q[0], p[1] - q[1]) < NEAR)).length;
  return matched / Math.max(a.length, b.length);
}

// Это то же фото/сцена, что уже внесена в эту смету? Три признака: тот же файл Telegram,
// та же сигнатура разбора, либо ≥70% предметов на тех же местах (перезалитое фото, чуть другой подсчёт).
export function findDuplicate(est, photoIds, scan) {
  for (const rec of est?.sitePhotos || []) {
    if ((photoIds || []).some((id) => (rec.ids || []).includes(id))) return rec;
    if (rec.sig === sceneSig(scan)) return rec;
    if (overlap(scenePoints(scan), rec.pts || []) >= 0.7) return rec;
  }
  return null;
}

export function duplicateMessage(rec) {
  return `Это фото уже внесено в эту смету (${asText(rec.mode)}). Повторно не вношу, чтобы не удвоить позиции. Если это другая стена или комната — нажмите кнопку.`;
}

const MODE_TEXT = { done: 'уже сделано', todo: 'нужно смонтировать', words: 'внесено по вашим словам' };

const asText = (mode) => (mode === 'words' ? MODE_TEXT.words : `как «${MODE_TEXT[mode]}»`);

// Запоминает, что это фото уже внесено в смету (кнопкой или словами) — для защиты от повтора.
export function recordScan(est, siteScan, mode) {
  siteScan.applied = mode;
  (est.sitePhotos || (est.sitePhotos = [])).push({ ids: siteScan.photoIds || [], sig: sceneSig(siteScan.scan), pts: scenePoints(siteScan.scan), mode });
}

/**
 * mode 'done' — вносим то, что уже установлено (розетки + выключатели);
 * mode 'todo' — вносим то, что предстоит смонтировать (точки без механизма — по умолчанию розетки).
 * Допущения: все розетки — шлейфы (по 3 гильзы), перемычки — по рамкам, остальное по сохранённым нормам.
 */
export function applySiteScan(user, mode) {
  const scan = user.siteScan?.scan;
  if (!scan) return { ok: false, text: 'Нет разбора фото. Пришлите фото объекта.' };
  if (user.siteScan.applied) {
    return { ok: false, text: `Это фото уже внесено (${asText(user.siteScan.applied)}). Отмените кнопкой «↩️ Отменить» или поправьте словами.` };
  }
  const t = scanTotals(scan);
  const done = mode === 'done';
  const sockets = done ? t.sockets : scan.empty_points.length;
  const switches = done ? t.switches : 0;
  const points = sockets + switches;
  if (!points) return { ok: false, text: done ? 'Установленных розеток и выключателей на фото нет.' : 'Точек без механизма на фото нет — вносить нечего.' };

  const est = E.ensureActive(user);
  const before = E.snapshot(est);
  E.addQty(user, est, '3.3', points);
  const cons = E.addConsumables(user, est,
    { sockets, sockets_loop: sockets, switches, multi_frames: done ? t.multi : [] }, { additive: true });
  recordScan(est, user.siteScan, mode);

  const lines = [`Внёс (${MODE_TEXT[mode]}):`, `— Монтаж розеток и выключателей (3.3): ${points} шт.`];
  if (cons.ok) {
    lines.push('— Расходники по вашим нормам: ' + cons.applied.map((l) => `${l.name.split(' (')[0].toLowerCase()} ${l.from_norms}`).join(', '));
  }
  lines.push('', `Допущения: все розетки считал шлейфами${done ? '' : ', пустые точки — розетками'}. Если иначе — просто напишите («шлейфов 5», «в точке 2 выключатель»).`);
  if (cons.ok && cons.price_missing) lines.push(`Цена не задана: ${cons.price_missing.map((x) => x.name.split(' (')[0].toLowerCase()).join(', ')} — напишите, например, «гильза 1 рубль».`);
  const t2 = E.totals(user, est);
  return {
    ok: true,
    text: lines.join('\n') + `\n\n💰 Итого: ${E.fmt(t2.total)} ${E.CURRENCY} · ${t2.count} поз.`,
    undo: () => { E.restore(est, before); user.siteScan.applied = null; },
    note: `Пользователь нажал кнопку «${MODE_TEXT[mode]}»: внесено монтаж 3.3 × ${points} и расходники по нормам (допущение: все розетки — шлейфы).`
  };
}
