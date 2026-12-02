import { Bot, InlineKeyboard, InputFile } from 'grammy';
import { loadUser, saveUser, serial } from './store.js';
import { runAgent, resetHistory, noteHistory } from './agent.js';
import { transcribe } from './llm/stt.js';
import { buildPdf } from './export/pdf.js';
import { buildXlsx } from './export/xlsx.js';
import * as E from './estimate.js';
import { applySiteScan } from './site.js';
import { scanMessage } from './vision.js';
import { startStatus } from './status.js';
import { keyStatus } from './llm/gemini.js';
import { groqKeyStatus } from './llm/groq.js';
import { staleKeyboards } from './stale.js';

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error('Не задан TELEGRAM_BOT_TOKEN (см. .env.example)');
  process.exit(1);
}
const allowed = new Set((process.env.ALLOWED_USER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean));

const bot = new Bot(token);
bot.api.config.use(staleKeyboards());
const undoStack = new Map(); // userId -> функция отката последнего изменения

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const num = (n) => String(n).replace('.', ',');

function chunks(text, size = 3800) {
  const out = [];
  let cur = '';
  for (const line of text.split('\n')) {
    if ((cur + '\n' + line).length > size) { out.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line;
  }
  if (cur) out.push(cur);
  return out;
}

function keyboard(hasItems, canUndo) {
  const kb = new InlineKeyboard();
  if (hasItems) kb.text('📋 Смета', 'act:show').text('📄 PDF', 'act:pdf').text('📊 Excel', 'act:xlsx').row();
  if (canUndo) kb.text('↩️ Отменить', 'act:undo');
  kb.text('🆕 Новая', 'act:new').text('🗂 Мои сметы', 'act:list');
  return kb;
}

function siteKeyboard() {
  return new InlineKeyboard().text('🔧 Нужно смонтировать', 'site:todo').text('✅ Уже сделано', 'site:done').row().text('🗂 Мои сметы', 'act:list');
}

function dupKeyboard() {
  return new InlineKeyboard().text('➕ Внести всё равно', 'site:again').text('🆕 Новая', 'act:new');
}

function summaryHtml(user, est) {
  const t = E.totals(user, est);
  const head = [`<b>${esc(est.name)}</b>`];
  if (est.client) head.push(`Клиент: ${esc(est.client)}`);
  if (est.address) head.push(`Объект: ${esc(est.address)}`);
  const lines = [head.join('\n'), ''];
  for (const r of E.buildRows(user, est)) {
    if (r.type === 'cat') lines.push(`\n<b>${esc(r.title)}</b>`);
    else lines.push(`${esc(E.shownCode(r.code))}${E.shownCode(r.code) ? ' ' : '• '}${esc(r.name)} — ${num(r.qty)} ${esc(r.unit)} × ${E.fmt(r.price)} = <b>${E.fmt(r.sum)}</b>`);
  }
  if (!t.count) lines.push('Пока нет ни одной позиции.');
  if (t.adjustments.length) {
    lines.push('', `Сумма по позициям: ${E.fmt(t.subtotal)}`);
    for (const a of t.adjustments) lines.push(`${esc(a.label)} (${a.percent > 0 ? '+' : ''}${num(a.percent)}%): ${a.amount > 0 ? '+' : ''}${E.fmt(a.amount)}`);
  }
  lines.push('', `<b>ИТОГО: ${E.fmt(t.total)} ${E.CURRENCY}</b>`);
  return lines.join('\n');
}

async function sendSummary(ctx, user, est, kb) {
  const parts = chunks(summaryHtml(user, est));
  for (let i = 0; i < parts.length; i++) {
    await ctx.reply(parts[i], { parse_mode: 'HTML', reply_markup: i === parts.length - 1 ? kb : undefined });
  }
}

const safeName = (est) => (est.name || 'Смета').replace(/[\\/:*?"<>|]/g, '_');

async function sendFile(ctx, user, est, kind) {
  if (!E.totals(user, est).count) return ctx.reply('В смете пока нет позиций.');
  await ctx.replyWithChatAction('upload_document');
  if (kind === 'pdf') return ctx.replyWithDocument(new InputFile(await buildPdf(user, est), `${safeName(est)}.pdf`));
  if (kind === 'xlsx') return ctx.replyWithDocument(new InputFile(await buildXlsx(user, est), `${safeName(est)}.xlsx`));
  return ctx.replyWithDocument(
    new InputFile(Buffer.from(JSON.stringify(E.toPwaPayload(user, est), null, 2)), `${safeName(est)}.json`),
    { caption: 'Файл для приложения «Смета электрика»: меню → 📥 импорт.' }
  );
}

// ---------- доступ ----------
bot.use(async (ctx, next) => {
  const id = String(ctx.from?.id || '');
  if (!id) return;
  if (allowed.size === 0 || !allowed.has(id)) {
    if (ctx.chat?.type === 'private') {
      await ctx.reply(`Доступ закрыт. Ваш Telegram ID: ${id}\nВладелец бота должен добавить его в ALLOWED_USER_IDS.`);
    }
    return;
  }
  return next();
});

const HELP =
  'Я составляю смету по вашему прайсу. Просто пишите или говорите, что нужно сделать:\n\n' +
  '🎤 «Кухня: 6 розеток в кирпиче, скрыто, кабеля 40 метров, штробы 25. Ещё вытяжка в ванной»\n' +
  '📷 Пришлите фото рукописного списка — я прочитаю и внесу\n' +
  '✏️ «Убери вытяжку», «сделай розеток 8», «скидка 5%», «клиент Иванов, ул. Ленина 5»\n\n' +
  'Команды:\n' +
  '/smeta — показать текущую смету\n' +
  '/pdf, /xlsx — выгрузить файл\n' +
  '/app — файл для приложения-PWA\n' +
  '/new — новая смета, /list — мои сметы\n' +
  '/rules — мои нормы расхода и правила\n' +
  '/undo — отменить последнее изменение';

bot.command(['start', 'help'], (ctx) => ctx.reply(HELP));

bot.command('smeta', (ctx) => serial(ctx.from.id, async () => {
  const user = loadUser(ctx.from.id);
  const est = E.activeEstimate(user);
  if (!est) return ctx.reply('Смета ещё не создана. Просто опишите работы.');
  await sendSummary(ctx, user, est, keyboard(true, undoStack.has(ctx.from.id)));
}));

for (const kind of ['pdf', 'xlsx', 'app']) {
  bot.command(kind, (ctx) => serial(ctx.from.id, async () => {
    const user = loadUser(ctx.from.id);
    const est = E.activeEstimate(user);
    if (!est) return ctx.reply('Смета ещё не создана.');
    await sendFile(ctx, user, est, kind === 'app' ? 'json' : kind);
  }));
}

bot.command('new', (ctx) => serial(ctx.from.id, async () => {
  const user = loadUser(ctx.from.id);
  const est = E.newEstimate(ctx.match.trim() || undefined);
  user.estimates[est.id] = est;
  user.activeId = est.id;
  saveUser(ctx.from.id);
  undoStack.delete(ctx.from.id);
  resetHistory(user);
  await ctx.reply(`Создана «${est.name}». Диктуйте работы.`);
}));

bot.command('keys', async (ctx) => {
  const fmtKeys = (name, list) => list.length
    ? `${name}:\n` + list.map((k, i) => `${i + 1}. ${k.key}${k.current ? ' ← работает' : ''}${k.pauses.length ? ` — пауза: ${k.pauses.map((p) => `${p.slot} ещё ${p.minutes} мин${p.kind === 'invalid' ? ' (не принят)' : ''}`).join(', ')}` : ''}`).join('\n')
    : `${name}: ключей нет`;
  await ctx.reply(`${fmtKeys('Gemini', keyStatus())}\n\n${fmtKeys('Groq (голос)', groqKeyStatus())}`);
});

bot.command('rules', (ctx) => serial(ctx.from.id, async () => {
  const user = loadUser(ctx.from.id);
  const rules = (user.rules || []).map((r, i) => `${i + 1}. ${esc(r)}`).join('\n') || 'пока нет';
  await ctx.reply(
    `<b>Нормы расхода</b>\n${esc(E.normsText(user, { forUser: true }))}\n\n<b>Правила и привычки</b>\n${rules}\n\n` +
    'Чтобы изменить, скажите боту: «на точку считай 3 самореза», «перемычек по 2», «забудь правило 1».',
    { parse_mode: 'HTML' }
  );
}));

// edit: правим сообщение меню на месте (для шагов внутри меню), а не шлём новое.
async function menu(ctx, text, kb, edit) {
  if (edit) { try { return await ctx.editMessageText(text, { reply_markup: kb }); } catch { /* не вышло — пришлём новым */ } }
  return ctx.reply(text, { reply_markup: kb });
}

async function listEstimates(ctx, user, { del = false, edit = false, note = '' } = {}) {
  const all = Object.values(user.estimates).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 15);
  if (!all.length) return menu(ctx, `${note}Смет пока нет.`.trim(), undefined, edit);
  const kb = new InlineKeyboard();
  for (const e of all) {
    kb.text(`${del ? '🗑 ' : e.id === user.activeId ? '✅ ' : ''}${e.name} — ${E.fmt(E.totals(user, e).total)}`, `${del ? 'del' : 'sw'}:${e.id}`).row();
  }
  if (del) kb.text('← Назад', 'lst:back');
  else kb.text('🗑 Удалить смету…', 'act:dellist');
  return menu(ctx, note + (del ? 'Какую смету удалить?' : 'Ваши сметы (нажмите, чтобы переключиться):'), kb, edit);
}
bot.command('list', (ctx) => serial(ctx.from.id, () => listEstimates(ctx, loadUser(ctx.from.id))));

async function doUndo(ctx) {
  const undo = undoStack.get(ctx.from.id);
  if (!undo) return ctx.reply('Нечего отменять.');
  const user = loadUser(ctx.from.id);
  undo();
  undoStack.delete(ctx.from.id);
  noteHistory(user, 'Пользователь отменил последнее изменение сметы (кнопка «Отменить»); внесённое в предыдущем шаге больше не действует.');
  saveUser(ctx.from.id);
  const est = E.activeEstimate(user);
  await ctx.reply('↩️ Отменил последнее изменение.');
  if (est) await sendSummary(ctx, user, est, keyboard(true, false));
}
bot.command('undo', (ctx) => serial(ctx.from.id, () => doUndo(ctx)));

bot.on('callback_query:data', (ctx) => serial(ctx.from.id, async () => {
  const data = ctx.callbackQuery.data;
  await ctx.answerCallbackQuery().catch(() => {});
  const user = loadUser(ctx.from.id);
  const est = E.activeEstimate(user);
  if (data === 'site:again') {
    if (!user.siteScan) return ctx.reply('Нет разбора фото. Пришлите фото объекта.');
    user.siteScan.applied = null;
    saveUser(ctx.from.id);
    return ctx.reply(scanMessage(user.siteScan.scan), { reply_markup: siteKeyboard() });
  }
  if (data === 'site:todo' || data === 'site:done') {
    const r = applySiteScan(user, data === 'site:done' ? 'done' : 'todo');
    if (!r.ok) return ctx.reply(r.text);
    // Сообщение с разбором остаётся в ленте, но уже без кнопок и с пометкой, что выбрано.
    await ctx.editMessageText(`${ctx.callbackQuery.message?.text || 'Разбор фото'}\n\n✅ Внесено: ${data === 'site:done' ? 'уже сделано' : 'нужно смонтировать'}`).catch(() => {});
    undoStack.set(ctx.from.id, r.undo);
    noteHistory(user, r.note);
    saveUser(ctx.from.id);
    return ctx.reply(r.text, { reply_markup: keyboard(true, true) });
  }
  if (data === 'act:show') {
    if (!est) return null;
    const kb = keyboard(true, undoStack.has(ctx.from.id));
    const parts = chunks(summaryHtml(user, est));
    if (parts.length === 1) {
      try { return await ctx.editMessageText(parts[0], { parse_mode: 'HTML', reply_markup: kb }); } catch (e) {
        if (/not modified/.test(e.message)) return; // смета уже на экране — повторное нажатие ничего не меняет
      }
    }
    return sendSummary(ctx, user, est, kb);
  }
  if (data === 'act:pdf') return est && sendFile(ctx, user, est, 'pdf');
  if (data === 'act:xlsx') return est && sendFile(ctx, user, est, 'xlsx');
  if (data === 'act:undo') return doUndo(ctx);
  if (data === 'act:list') return listEstimates(ctx, user);
  if (data === 'act:dellist') return listEstimates(ctx, user, { del: true, edit: true });
  if (data === 'lst:back') return listEstimates(ctx, user, { edit: true });
  if (data === 'act:new') {
    const n = E.newEstimate();
    user.estimates[n.id] = n;
    user.activeId = n.id;
    saveUser(ctx.from.id);
    undoStack.delete(ctx.from.id);
    resetHistory(user);
    return ctx.reply('Создана новая смета. Диктуйте работы (можно сразу назвать клиента и адрес).');
  }
  if (data.startsWith('del:')) {
    const target = user.estimates[data.slice(4)];
    if (!target) return ctx.reply('Смета не найдена.');
    return menu(ctx, `Удалить «${target.name}» (${E.fmt(E.totals(user, target).total)} ${E.CURRENCY})? Это нельзя отменить.`,
      new InlineKeyboard().text('🗑 Да, удалить', `delok:${target.id}`).text('Отмена', 'lst:back'), true);
  }
  if (data.startsWith('delok:')) {
    const target = user.estimates[data.slice(6)];
    if (!target) return ctx.reply('Смета уже удалена.');
    delete user.estimates[target.id];
    if (user.activeId === target.id) {
      user.activeId = Object.values(user.estimates).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id || null;
      undoStack.delete(ctx.from.id);
      resetHistory(user);
    }
    saveUser(ctx.from.id);
    return listEstimates(ctx, user, { edit: true, note: `Смета «${target.name}» удалена.\n\n` });
  }
  if (data.startsWith('sw:')) {
    const target = user.estimates[data.slice(3)];
    if (!target) return ctx.reply('Смета не найдена.');
    user.activeId = target.id;
    saveUser(ctx.from.id);
    undoStack.delete(ctx.from.id);
    resetHistory(user);
    await ctx.deleteMessage().catch(() => {}); // меню выбора больше не нужно
    return sendSummary(ctx, user, target, keyboard(true, false));
  }
}));

// ---------- обработка сообщений ----------

async function download(ctx, fileId) {
  const f = await ctx.api.getFile(fileId);
  if (f.file_size && f.file_size > 19 * 1024 * 1024) throw new Error('Файл слишком большой (лимит Telegram для ботов — 20 МБ)');
  const res = await fetch(`https://api.telegram.org/file/bot${token}/${f.file_path}`);
  if (!res.ok) throw new Error(`Не удалось скачать файл из Telegram (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

// Обёртка Telegram для статуса долгой операции (см. status.js).
const ioOf = (ctx) => ({
  typing: () => ctx.replyWithChatAction('typing'),
  send: async (text, opts) => (await ctx.reply(text, opts)).message_id,
  edit: (id, text, opts) => ctx.api.editMessageText(ctx.chat.id, id, text, opts),
  del: (id) => ctx.api.deleteMessage(ctx.chat.id, id)
});

async function handleInput(ctx, input) {
  const userId = ctx.from.id;
  return serial(userId, async () => {
    const user = loadUser(userId);
    const hasPhoto = !!input.images?.length;
    // Фото разбирается долго — статус показываем сразу, для текста — если ждём дольше 5 секунд.
    const label = hasPhoto ? '📷 Разбираю фото' : input.heard ? `🎤 «${input.heard.slice(0, 300)}»\n⏳ Думаю` : '⏳ Думаю';
    const status = startStatus(ioOf(ctx), label, { delayMs: hasPhoto ? 0 : 5000 });
    try {
      const { reply, changed, undo, scanned } = await runAgent(userId, user, input);
      if (changed) undoStack.set(userId, undo);
      saveUser(userId); // история диалога меняется при каждом сообщении
      const est = E.activeEstimate(user);
      const t = est ? E.totals(user, est) : null;
      const footer = !scanned && t && t.count ? `\n\n💰 Итого: ${E.fmt(t.total)} ${E.CURRENCY} · ${t.count} поз.` : '';
      const parts = chunks((input.heard ? `🎤 «${input.heard}»\n\n` : '') + reply + footer);
      const kb = scanned === 'dup' ? dupKeyboard() : scanned ? siteKeyboard() : keyboard(!!(t && t.count), undoStack.has(userId));
      // Первая часть заменяет статус; остальные — новыми сообщениями, кнопки — под последней.
      await status.finish(parts[0], parts.length === 1 ? { reply_markup: kb } : undefined);
      for (let i = 1; i < parts.length; i++) {
        await ctx.reply(parts[i], { reply_markup: i === parts.length - 1 ? kb : undefined });
      }
      const ms = status.elapsed();
      if (ms > 15000) console.warn(`[${userId}] медленная обработка: ${Math.round(ms / 1000)} с`);
    } catch (e) {
      console.error('agent error:', e);
      saveUser(userId); // сообщение сохранено как «необработанное» и учтётся в следующем ответе
      const quota = /429|RESOURCE_EXHAUSTED/.test(e.message);
      const gone = /Gemini 404/.test(e.message);
      const slow = e.status === 504 || /нет ответа за/.test(e.message);
      await status.finish(gone
        ? '⚠️ Модель Gemini, указанная в настройках, больше недоступна. Обновите бота (git pull) и впишите в .env актуальную GEMINI_MODEL — подробности в журнале.'
        : quota
        ? '⏳ Исчерпан лимит бесплатного ИИ-сервиса (минутный или дневной). Повторите через минуту; если не проходит — лимит сбросится позже.'
        : slow
        ? '⏱ ИИ-сервис не ответил вовремя. Повторите запрос. Если так каждый раз — выберите более быструю модель в .env (GEMINI_MODEL / GEMINI_VISION_MODEL).'
        : `⚠️ Не получилось обработать: ${e.message.slice(0, 200)}`);
    }
  });
}

bot.on('message:text', (ctx) => {
  if (ctx.message.text.startsWith('/')) return;
  return handleInput(ctx, { text: ctx.message.text });
});

bot.on(['message:voice', 'message:audio'], async (ctx) => {
  const media = ctx.message.voice || ctx.message.audio;
  try {
    await ctx.replyWithChatAction('typing');
    const text = await transcribe(await download(ctx, media.file_id));
    if (!text) return ctx.reply('Не удалось разобрать речь. Попробуйте ещё раз, говоря ближе к микрофону.');
    return handleInput(ctx, { text, heard: text });
  } catch (e) {
    console.error('voice error:', e);
    return ctx.reply(`⚠️ Не получилось распознать голос: ${e.message.slice(0, 200)}`);
  }
});

// Несколько фото одним альбомом объединяем в один запрос.
const albums = new Map();
async function handleImage(ctx, fileId, mimeType, uniqueId) {
  let buf;
  try { buf = await download(ctx, fileId); } catch (e) { return ctx.reply(`⚠️ ${e.message}`); }
  const img = { mimeType, data: buf };
  const caption = ctx.message.caption || '';
  const gid = ctx.message.media_group_id;
  if (!gid) return handleInput(ctx, { text: caption, images: [img], photoIds: uniqueId ? [uniqueId] : [] });
  let a = albums.get(gid);
  if (!a) {
    a = { images: [], ids: [], caption: '', timer: null };
    albums.set(gid, a);
  }
  a.images.push(img);
  if (uniqueId) a.ids.push(uniqueId);
  a.caption = a.caption || caption;
  clearTimeout(a.timer);
  a.timer = setTimeout(() => {
    albums.delete(gid);
    handleInput(ctx, { text: a.caption, images: a.images, photoIds: a.ids });
  }, 1500);
}
bot.on('message:photo', (ctx) => handleImage(ctx, ctx.message.photo.at(-1).file_id, 'image/jpeg', ctx.message.photo.at(-1).file_unique_id));
bot.on('message:document', (ctx) => {
  const d = ctx.message.document;
  if (d.mime_type?.startsWith('image/')) return handleImage(ctx, d.file_id, d.mime_type, d.file_unique_id);
  return ctx.reply('Пришлите, пожалуйста, фото (картинкой), голосовое или текст.');
});

bot.catch((err) => console.error('bot error:', err.error || err));

await bot.api.setMyCommands([
  { command: 'smeta', description: 'Показать текущую смету' },
  { command: 'pdf', description: 'Выгрузить PDF' },
  { command: 'xlsx', description: 'Выгрузить Excel' },
  { command: 'new', description: 'Новая смета' },
  { command: 'list', description: 'Мои сметы' },
  { command: 'rules', description: 'Мои нормы и правила' },
  { command: 'keys', description: 'Состояние API-ключей' },
  { command: 'undo', description: 'Отменить последнее изменение' },
  { command: 'help', description: 'Что я умею' }
]).catch((e) => console.warn('setMyCommands:', e.message));
console.log(`Бот запущен. Разрешённых пользователей: ${allowed.size}`);
bot.start();
