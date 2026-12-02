// PDF сметы (pdfkit): шапка-баннер, реквизиты, таблица по разделам, итог, подписи.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { buildRows, totals, fmt, shownCode, CURRENCY } from '../estimate.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FONT = path.resolve(HERE, '../../fonts/DejaVuSans.ttf');
const FONT_B = path.resolve(HERE, '../../fonts/DejaVuSans-Bold.ttf');
const ASSETS = path.resolve(HERE, '../../../assets');

const ACCENT = '#1f3b5c';
const LIGHT = '#eef2f7';

export function buildPdf(user, est) {
  const rows = buildRows(user, est);
  const t = totals(user, est);
  const theme = process.env.PRINT_HEADER || 'dark'; // dark | light | kids | none
  const banner = path.join(ASSETS, `header-${theme}.jpg`);

  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: est.name } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const L = 40;
  const W = 515;
  const cols = [34, 247, 44, 62, 48, 80]; // №, наименование, ед., цена, кол-во, сумма
  const xs = cols.reduce((acc, w, i) => (acc.push(i ? acc[i - 1] + cols[i - 1] : L), acc), []);
  const BOTTOM = 842 - 60;

  doc.font(FONT);
  let y = 40;
  if (theme !== 'none' && fs.existsSync(banner)) {
    doc.save().roundedRect(L, y, W, 92, 6).clip();
    doc.image(banner, L, y, { cover: [W, 92], align: 'center', valign: 'center' });
    doc.restore();
    y += 106;
  }

  doc.font(FONT_B).fontSize(17).fillColor(ACCENT).text(est.name, L, y, { width: 330 });
  const titleBottom = doc.y;
  doc.font(FONT).fontSize(9).fillColor('#555').text(`Смета на электромонтажные работы · ${t.count} поз.`, L, titleBottom + 2, { width: 330 });
  const metaLeft = titleBottom;
  let my = y;
  const meta = [['Клиент', est.client], ['Объект', est.address], ['Дата', est.date]].filter(([, v]) => v);
  for (const [k, v] of meta) {
    doc.font(FONT).fontSize(8).fillColor('#777').text(k, 385, my, { width: 50 });
    doc.font(FONT_B).fontSize(9).fillColor('#111').text(v, 435, my, { width: 120 });
    my = Math.max(my + 13, doc.y + 2);
  }
  y = Math.max(doc.y, my, metaLeft) + 10;
  if (est.comment) {
    doc.font(FONT).fontSize(9).fillColor('#444');
    const h = doc.heightOfString(est.comment, { width: W - 16 }) + 10;
    doc.save().roundedRect(L, y, W, h, 4).fill(LIGHT).restore();
    doc.fillColor('#333').text(est.comment, L + 8, y + 5, { width: W - 16 });
    y += h + 8;
  }

  const head = () => {
    doc.save().rect(L, y, W, 20).fill(ACCENT).restore();
    doc.font(FONT_B).fontSize(8.5).fillColor('#fff');
    ['№', 'Наименование работ', 'Ед.', `Цена, ${CURRENCY}`, 'Кол-во', `Сумма, ${CURRENCY}`].forEach((h, i) => {
      doc.text(h, xs[i] + 3, y + 6, { width: cols[i] - 6, align: i > 2 ? 'right' : 'left', lineBreak: false });
    });
    y += 20;
  };
  const ensure = (h) => {
    if (y + h > BOTTOM) { doc.addPage(); y = 40; head(); }
  };
  head();

  let zebra = false;
  for (const r of rows) {
    if (r.type === 'cat') {
      ensure(40);
      doc.save().rect(L, y, W, 18).fill(LIGHT).restore();
      doc.font(FONT_B).fontSize(9).fillColor(ACCENT).text(r.title, L + 4, y + 5, { width: W - 8, lineBreak: false });
      y += 18;
      zebra = false;
      continue;
    }
    doc.font(FONT).fontSize(8.5);
    const h = Math.max(doc.heightOfString(r.name, { width: cols[1] - 6 }), 10) + 8;
    ensure(h);
    doc.font(FONT).fontSize(8.5).fillColor('#222');
    doc.text(shownCode(r.code) || '•', xs[0] + 3, y + 4, { width: cols[0] - 6, lineBreak: false });
    doc.text(r.name, xs[1] + 3, y + 4, { width: cols[1] - 6 });
    doc.text(r.unit || '', xs[2] + 3, y + 4, { width: cols[2] - 6, lineBreak: false });
    doc.text(fmt(r.price), xs[3] + 3, y + 4, { width: cols[3] - 6, align: 'right', lineBreak: false });
    doc.text(String(r.qty).replace('.', ','), xs[4] + 3, y + 4, { width: cols[4] - 6, align: 'right', lineBreak: false });
    doc.font(FONT_B).text(fmt(r.sum), xs[5] + 3, y + 4, { width: cols[5] - 6, align: 'right', lineBreak: false });
    y += h;
    doc.save().moveTo(L, y).lineTo(L + W, y).lineWidth(0.4).strokeColor('#d5dbe3').stroke().restore();
    zebra = !zebra;
  }

  const sumRow = (label, value, bold, fill) => {
    ensure(24);
    if (fill) doc.save().rect(L, y, W, 22).fill(fill).restore();
    doc.font(bold ? FONT_B : FONT).fontSize(bold ? 11 : 9).fillColor(fill ? '#fff' : '#222');
    doc.text(label, L + 6, y + (bold ? 6 : 6), { width: W - 130, lineBreak: false });
    doc.text(value, L + W - 124, y + 6, { width: 118, align: 'right', lineBreak: false });
    y += 22;
  };
  if (t.adjustments.length) {
    sumRow('Сумма по позициям', fmt(t.subtotal), false, null);
    for (const a of t.adjustments) sumRow(`${a.label} (${a.percent > 0 ? '+' : ''}${String(a.percent).replace('.', ',')}%)`, (a.amount > 0 ? '+' : '') + fmt(a.amount), false, null);
  }
  sumRow(`ИТОГО, ${CURRENCY}`, fmt(t.total), true, ACCENT);

  ensure(90);
  y += 38;
  const signW = 220;
  for (const [i, cap] of ['Исполнитель / подпись, ФИО', 'Заказчик / подпись, ФИО'].entries()) {
    const x = L + i * (W - signW);
    doc.save().moveTo(x, y).lineTo(x + signW, y).lineWidth(0.6).strokeColor('#555').stroke().restore();
    doc.font(FONT).fontSize(8).fillColor('#666').text(cap, x, y + 4, { width: signW, lineBreak: false });
  }

  // Колонтитул на каждой странице
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0; // иначе текст у нижнего края создаёт пустую страницу
    doc.font(FONT).fontSize(7.5).fillColor('#999')
      .text(`Смета электрика · ${est.date} · стр. ${i + 1} из ${range.count}`, L, 842 - 40, { width: W, align: 'center', lineBreak: false });
  }
  doc.end();
  return done;
}
