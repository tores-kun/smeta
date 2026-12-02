import ExcelJS from 'exceljs';
import { buildRows, totals, shownCode, CURRENCY } from '../estimate.js';

export async function buildXlsx(user, est) {
  const t = totals(user, est);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Смета');
  ws.columns = [{ width: 8 }, { width: 62 }, { width: 10 }, { width: 14 }, { width: 10 }, { width: 16 }];

  ws.addRow([est.name]).font = { bold: true, size: 14 };
  if (est.client) ws.addRow(['Клиент:', est.client]);
  if (est.address) ws.addRow(['Объект:', est.address]);
  ws.addRow(['Дата:', est.date]);
  if (est.comment) ws.addRow(['Комментарий:', est.comment]);
  ws.addRow([]);

  const head = ws.addRow(['№', 'Наименование работ', 'Ед. изм.', `Цена, ${CURRENCY}`, 'Кол-во', `Сумма, ${CURRENCY}`]);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3B5C' } }; });

  const first = head.number + 1;
  for (const r of buildRows(user, est)) {
    if (r.type === 'cat') {
      const row = ws.addRow([r.title]);
      row.font = { bold: true };
      ws.mergeCells(row.number, 1, row.number, 6);
      row.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2F7' } };
    } else {
      const row = ws.addRow([shownCode(r.code) || '•', r.name, r.unit, r.price, r.qty, null]);
      row.getCell(6).value = { formula: `D${row.number}*E${row.number}`, result: r.sum };
      row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
    }
  }
  const last = ws.rowCount;
  ws.eachRow((row, n) => { if (n >= first) { row.getCell(4).numFmt = '#,##0.00'; row.getCell(6).numFmt = '#,##0.00'; } });

  const sumRange = `F${first}:F${last}`;
  const sub = ws.addRow(['', 'Сумма по позициям', '', '', '', null]);
  sub.getCell(6).value = { formula: `SUM(${sumRange})`, result: t.subtotal };
  let totalFormula = `F${sub.number}`;
  for (const a of t.adjustments) {
    const row = ws.addRow(['', `${a.label} (${a.percent > 0 ? '+' : ''}${a.percent}%)`, '', '', '', null]);
    row.getCell(6).value = { formula: `ROUND(F${sub.number}*${a.percent}/100,2)`, result: a.amount };
    totalFormula += `+F${row.number}`;
  }
  const tot = ws.addRow(['', 'ИТОГО', '', '', '', null]);
  tot.getCell(6).value = { formula: totalFormula, result: t.total };
  tot.font = { bold: true, size: 12 };
  ws.eachRow((row, n) => { if (n > last) row.getCell(6).numFmt = '#,##0.00'; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
