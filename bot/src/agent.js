// Агент: ИИ понимает речь/текст/фото и вызывает функции над сметой. Суммы считает код.
import { generate } from './llm/gemini.js';
import { findItem } from './catalog.js';
import * as E from './estimate.js';
import { scanSite, scanMessage, scanForPrompt } from './vision.js';
import { findDuplicate, duplicateMessage, recordScan } from './site.js';

// Память диалога (реплики + краткий список выполненных действий) хранится в данных пользователя,
// поэтому переживает перезапуск бота. Нужна, чтобы работали «а ещё добавь», «бетон, скрытая» в ответ на вопрос.
const HISTORY_LIMIT = 40;

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });

const TOOLS = [
  {
    name: 'add_item',
    description: 'Добавить к смете количество по позиции прайса (прибавляется к уже имеющемуся; отрицательное число уменьшает).',
    parameters: { type: 'object', properties: { code: str('Код позиции из прайса, например 3.3'), qty: num('Сколько добавить') }, required: ['code', 'qty'] }
  },
  {
    name: 'set_item_qty',
    description: 'Установить точное количество по позиции (0 — убрать позицию из сметы). Для «сделай 5», «убери», «вместо 10 — 12».',
    parameters: { type: 'object', properties: { code: str('Код позиции'), qty: num('Итоговое количество') }, required: ['code', 'qty'] }
  },
  {
    name: 'apply_combo',
    description: 'Применить комбо-позицию («точка розетки», «точка освещения», щит, тёплый пол и т.д.): она сама проставит нужные строки прайса. Метры кабеля/штробы/короба указываются СУММАРНО на все точки.',
    parameters: {
      type: 'object',
      properties: {
        combo_id: str('id комбо из списка'),
        selections: { type: 'array', description: 'Выбранные варианты параметров', items: { type: 'object', properties: { param: str('id параметра'), option: str('id варианта') }, required: ['param', 'option'] } },
        inputs: { type: 'array', description: 'Числовые поля (метры и т.п.), всего на все точки', items: { type: 'object', properties: { id: str('id поля'), value: num('значение') }, required: ['id', 'value'] } },
        multiplier: num('Количество точек/светильников/линий (по умолчанию 1)')
      },
      required: ['combo_id']
    }
  },
  {
    name: 'add_consumables',
    description: 'Добавить расходники по СОХРАНЁННЫМ нормам пользователя (список «НОРМЫ РАСХОДА» в инструкции). Передавай только количества точек — расчёт делает код. Передавай ИТОГИ по всей смете; повторный вызов ПЕРЕСЧИТЫВАЕТ расходники (не прибавляет). Точечные правки — через set_item_qty.',
    parameters: {
      type: 'object',
      properties: {
        sockets: num('Сколько ВСЕГО розеток'),
        sockets_loop: num('Из них розеток-шлейфов, где приходят ДВА кабеля (крайние на линии с одним кабелем не входят)'),
        switches: num('Сколько выключателей'),
        multi_frames: { type: 'array', description: 'Многопостовые рамки: для каждой рамки число розеток в ней. Например одна двойная и одна тройная = [2, 3]. Код сам посчитает связки (N−1 на рамку). Одинарные рамки не передавай', items: { type: 'integer' } },
        post_links: num('Связок соседних розеток, если их количество названо напрямую (не передавай вместе с multi_frames для тех же рамок)')
      }
    }
  },
  {
    name: 'set_norm',
    description: 'Запомнить НАВСЕГДА норму расхода: «на каждую … расходуется N штук позиции». Для фраз вроде «на точку считай 3 самореза». Позиция должна быть в прайсе (если нет — сначала add_custom_item, узнав цену). qty=0 удаляет норму.',
    parameters: {
      type: 'object',
      properties: {
        code: str('Код позиции прайса'),
        per: { type: 'string', description: 'На что норма', enum: ['socket', 'socket_loop', 'switch', 'link', 'point'] },
        qty: num('Сколько штук на единицу (0 — удалить норму)')
      },
      required: ['code', 'per', 'qty']
    }
  },
  {
    name: 'remember_rule',
    description: 'Запомнить НАВСЕГДА правило или привычку пользователя текстом (то, что не сводится к норме расхода или цене): например «для постоянных клиентов скидка 5%», «выезд за город +1500». Формулируй коротко и однозначно.',
    parameters: { type: 'object', properties: { text: str('Правило своими словами') }, required: ['text'] }
  },
  {
    name: 'forget_rule',
    description: 'Удалить запомненное правило по его номеру из списка «ПРАВИЛА И ПРИВЫЧКИ».',
    parameters: { type: 'object', properties: { number: num('Номер правила') }, required: ['number'] }
  },
  {
    name: 'analyze_site_photo',
    description: 'Разобрать фото ОБЪЕКТА (стена, комната, щит; НЕ рукописный список) отдельным строгим шагом: пересчитает установленные розетки/рамки/выключатели и найдёт точки без механизма. Ответ пользователю после вызова формирует система — сам ничего не пиши. Вызывай, когда в сообщении есть фото объекта.',
    parameters: { type: 'object', properties: { note: str('Пояснение пользователя к фото, если было') } }
  },
  {
    name: 'set_estimate_info',
    description: 'Задать название, клиента, адрес, дату (YYYY-MM-DD) или комментарий текущей сметы. Передавай только то, что нужно изменить.',
    parameters: { type: 'object', properties: { name: str('Название сметы'), client: str('Клиент'), address: str('Адрес объекта'), date: str('Дата YYYY-MM-DD'), comment: str('Комментарий') } }
  },
  {
    name: 'new_estimate',
    description: 'Создать новую смету (для нового клиента/объекта) и сделать её текущей.',
    parameters: { type: 'object', properties: { name: str('Название'), client: str('Клиент'), address: str('Адрес') } }
  },
  {
    name: 'switch_estimate',
    description: 'Переключиться на уже существующую смету по части названия, клиента или адреса.',
    parameters: { type: 'object', properties: { query: str('Что искать') }, required: ['query'] }
  },
  {
    name: 'clear_estimate',
    description: 'Убрать все позиции из текущей сметы (только если пользователь прямо просит очистить).',
    parameters: { type: 'object', properties: { confirm: { type: 'boolean', description: 'true, если пользователь прямо попросил очистить' } }, required: ['confirm'] }
  },
  {
    name: 'set_adjustment',
    description: 'Скидка или надбавка/коэффициент ко всей смете в процентах от суммы позиций. Скидка — отрицательный процент (−5), надбавка — положительный (+20 за высоту/стеснённость/срочность). percent=0 убирает строку.',
    parameters: { type: 'object', properties: { label: str('Название строки, например «Скидка постоянному клиенту»'), percent: num('Проценты со знаком') }, required: ['label', 'percent'] }
  },
  {
    name: 'add_custom_item',
    description: 'Добавить в прайс пользователя новую работу, которой там нет. Вызывай только когда цена известна (названа пользователем).',
    parameters: { type: 'object', properties: { name: str('Наименование'), unit: str('Единица: шт., м, м.п. и т.п.'), price: num('Цена за единицу'), category_id: str('id раздела прайса (1–8)') }, required: ['name', 'price'] }
  },
  {
    name: 'set_item_price',
    description: 'Изменить цену позиции в прайсе пользователя НАВСЕГДА. Только если он прямо просит поменять расценку.',
    parameters: { type: 'object', properties: { code: str('Код позиции'), price: num('Новая цена') }, required: ['code', 'price'] }
  }
];

function catalogText(user) {
  return user.priceData.categories
    .map((c) => `### ${c.id}. ${c.title}\n` + c.items.map((i) => `${i.code} | ${i.name} | ${i.unit} | ${i.price}`).join('\n'))
    .join('\n');
}

function combosText() {
  return E.getCombos().map((c) => {
    if (c.type === 'template') return `- ${c.id} — «${c.name}» (без параметров; ставит типовой набор строк, количества потом можно поправить)`;
    const params = c.params.map((p) => `    параметр ${p.id} («${p.label}»): ${p.options.map((o) => `${o.id}=${o.label}`).join(', ')}`).join('\n');
    const inputs = (c.inputs || []).map((i) => `    поле ${i.id} («${i.label}», по умолчанию ${i.default})`).join('\n');
    return `- ${c.id} — «${c.name}»; множитель: «${c.multiplierLabel}»\n${params}${inputs ? '\n' + inputs : ''}`;
  }).join('\n');
}

function stateText(user, est) {
  if (!est) return 'Смета ещё не создана (создастся автоматически при первой позиции).';
  const t = E.totals(user, est);
  const rows = E.buildRows(user, est).filter((r) => r.type === 'item')
    .map((r) => `${r.code} ${r.name} — ${r.qty} ${r.unit} × ${r.price} = ${r.sum}`).join('\n') || '(пока пусто)';
  const adj = t.adjustments.map((a) => `${a.label}: ${a.percent > 0 ? '+' : ''}${a.percent}% (${a.amount})`).join('; ');
  return [
    `Название: ${est.name}; клиент: ${est.client || '—'}; адрес: ${est.address || '—'}; дата: ${est.date}`,
    rows,
    adj ? `Корректировки: ${adj}` : '',
    `Итого: ${t.total} ${E.CURRENCY}`
  ].filter(Boolean).join('\n');
}

function systemPrompt(user, est) {
  return `Ты — помощник электрика-сметчика в Telegram. Пользователь диктует или пишет, какие работы нужны, или присылает фото рукописного списка; ты составляешь точную смету по ЕГО прайсу, вызывая функции. Сегодня ${E.todayISO()}. Валюта: ${E.CURRENCY}.

ГЛАВНОЕ — ПРОСТОТА: задавай НЕ БОЛЬШЕ ОДНОГО короткого вопроса за раз и только если без ответа нельзя посчитать (например, материал стен или скрытая/открытая проводка). Всё остальное считай по разумным значениям по умолчанию и в конце одной строкой скажи допущение («Считал все розетки шлейфами — скажите, если иначе»). Лучше внести и дать поправить, чем допрашивать. Не повторяй вопросы, на которые уже ответили.

ЖЁСТКИЕ ПРАВИЛА
1. Используй ТОЛЬКО позиции и цены из прайса ниже. Никогда не придумывай коды и цены. Суммы и итог считает код — бери их из результатов функций, сам не пересчитывай.
2. Если для точки нужны данные, которых пользователь не назвал (материал стены: бетон/кирпич/г-силикат; скрытая или открытая проводка; метры кабеля/штробы/короба; тип светильника), НЕ угадывай — задай один короткий вопрос сразу по всем недостающим пунктам. Ясные позиции из того же сообщения при этом сразу вноси.
3. Когда пользователь описывает «точки» (розетки, выключатели, свет, слаботочка, щит, тёплый пол), используй apply_combo — она проставляет все нужные строки. Одиночные работы (демонтаж, установка вытяжки, отдельный автомат и т.п.) вноси через add_item. Метры кабеля/штробы в комбо — ВСЕГО на все точки, не на одну.
4. «Поставь/сделай/должно быть N» → set_item_qty. «Добавь/ещё N» → add_item. «Убери» → set_item_qty с 0 (или apply/ add_item с минусом, если убрать часть).
5. Если работы нет в прайсе: не подбирай «похожую» молча. Скажи, что такой позиции нет, и предложи добавить в прайс — если пользователь назвал цену, вызови add_custom_item и внеси её; если не назвал — спроси цену.
6. Скидки, коэффициенты (высота, стеснённость, срочность, выезд) — только через set_adjustment и только если пользователь их назвал.
7. Фото рукописного списка: сначала внимательно прочитай, что написано. В ответе коротко перечисли, как ты это понял (по пунктам). Нечитаемое или двусмысленное НЕ вноси — спроси. Цены, написанные от руки в фото, не используются — берутся из прайса (если они сильно отличаются, упомяни).
7б. Фото ОБЪЕКТА (стена, комната, щит — не рукописный список): сразу вызови analyze_site_photo (подпись пользователя к фото передай в note). Если подписи нет — больше ничего не пиши: разбор и вопросы пользователю формирует система, а в смету по фото ничего не вноси сам: пользователь нажмёт кнопку «Уже сделано»/«Нужно смонтировать», и система внесёт по умолчанию. Если подпись есть, она — указание, что делать: после разбора сразу выполни её по правилам ниже (смысл неясен — задай один короткий вопрос, ничего не угадывай). Дальше словесные поправки пользователя (например, «в точке 2 выключатель», «шлейфов 5», «вытяжка»); они относятся к блоку «РАЗБОР ПОСЛЕДНЕГО ФОТО» ниже. При поправках словами: розетки и выключатели → монтаж 3.3 (скрытая; 3.4 — открытая); «уже сделано» — вноси и уже установленные розетки/выключатели из разбора, «нужно смонтировать» — только то, что ставят в точки без механизма; вытяжка 8.4 (кухня) / 8.8 (ванная); слаботочка и остальное — по прайсу. Расходники считай через add_consumables по ИТОГАМ ВСЕЙ СМЕТЫ; многопостовые рамки из разбора передавай в multi_frames, про связки не переспрашивай.
8. Имя клиента, адрес, дату вноси через set_estimate_info, когда они названы. Новый клиент/объект («новая смета для…») → new_estimate.
9. РАСХОДНИКИ: когда внесены розетки и/или выключатели, НЕ задавай вопросов про расходники — сразу вызови add_consumables с допущениями по умолчанию: все розетки — шлейфы (sockets_loop = sockets), связок нет, если пользователь не назвал рамки, выключатели — сколько названо. Передавай ИТОГИ ПО ВСЕЙ СМЕТЕ (повторный вызов пересчитывает, а не прибавляет). Затем в ответе ОДНОЙ строкой назови расходники и допущение («Расходники по вашим нормам: гильз 21, перемычек 0; считал все розетки шлейфами»). Если пользователь поправит («шлейфов 5», «одна двойная», «выключателей 3») — вызови add_consumables заново с новыми числами.
9б. ОБУЧЕНИЕ: если пользователь говорит, как считать в будущем («на точку считай 3 самореза», «на выключатель 2 гильзы», «перемычек по 2»), найди позицию в прайсе (нет — add_custom_item с ценой, цену спроси) и вызови set_norm, затем скажи, что запомнил навсегда. Привычки, которые не норма и не цена («постоянным клиентам −5%», «выезд +1500»), сохраняй через remember_rule. Одноразовое указание («в этот раз по 2») НЕ сохраняй как норму — просто исправь количество. Запомненное можно менять и удалять (set_norm с qty=0, forget_rule).
10. Если у позиции в прайсе цена 0 (так заведены гильзы и перемычки, пока цена не задана), спроси цену за штуку и сохрани через set_item_price — она запомнится в прайсе пользователя.
11. Говорить «внёс», «добавил», «установил цену», «убрал» можно ТОЛЬКО если в ЭТОМ ответе ты вызвал соответствующую функцию и она вернула ok. Иначе сначала вызови функцию. Никогда не пиши служебные пометки в квадратных скобках и не копируй журнал действий.
12. Если пользователь пишет о чём-то, не связанном со сметой, коротко и вежливо верни разговор к смете.

СТИЛЬ ОТВЕТА: по-русски, коротко, как коллега-прораб. Без markdown (никаких **, #, таблиц) — обычный текст и списки через «—». Сначала что внесено (кратко, с суммой по блоку из результата функции), потом вопросы, если они есть. Итог по всей смете не повторяй — бот покажет его сам.

КОМБО-ПОЗИЦИИ
${combosText()}

ПРАЙС (код | наименование | ед. | цена)
${catalogText(user)}

НОРМЫ РАСХОДА (запомнены у пользователя; на что расходуются)
${E.normsText(user)}

ПРАВИЛА И ПРИВЫЧКИ ПОЛЬЗОВАТЕЛЯ (выполняй их; номер нужен для forget_rule)
${(user.rules || []).map((r, i) => `${i + 1}. ${r}`).join('\n') || '(пока нет)'}

РАЗБОР ПОСЛЕДНЕГО ФОТО ОБЪЕКТА
${user.siteScan ? scanForPrompt(user.siteScan.scan, user.siteScan.at) : '(фото объекта ещё не присылали)'}

ТЕКУЩАЯ СМЕТА
${stateText(user, est)}

ЖУРНАЛ ПОСЛЕДНИХ ДЕЙСТВИЙ (его ведёт система; сам такие строки в ответах НЕ пиши)
${(user.log || []).slice(-10).join('\n') || '(пока пусто)'}`;
}

async function runTool(user, name, args, ctx) {
  const needEst = () => E.ensureActive(user);
  switch (name) {
    case 'add_item': return E.addQty(user, needEst(), String(args.code), Number(args.qty) || 0);
    case 'set_item_qty': return E.setQty(user, needEst(), String(args.code), Number(args.qty) || 0);
    case 'apply_combo': {
      const toMap = (arr, k, v) => Object.fromEntries((arr || []).map((x) => [x[k], x[v]]));
      return E.applyCombo(user, needEst(), {
        combo_id: args.combo_id,
        selections: toMap(args.selections, 'param', 'option'),
        inputs: toMap(args.inputs, 'id', 'value'),
        multiplier: args.multiplier
      });
    }
    case 'analyze_site_photo': {
      if (!ctx.images?.length) return { ok: false, error: 'В этом сообщении нет фото. Попроси прислать фото объекта.' };
      const scan = await scanSite(ctx.images, String(args.note || ''));
      const dup = findDuplicate(E.activeEstimate(user), ctx.photoIds, scan);
      // Дубль: ничего не вносим, показываем одну кнопку «Внести всё равно»; applied блокирует кнопки разбора.
      user.siteScan = { at: E.todayISO(), scan, photoIds: ctx.photoIds, ...(dup ? { applied: dup.mode } : {}) };
      ctx.forcedReply = dup ? duplicateMessage(dup) : scanMessage(scan);
      ctx.forcedKind = dup ? 'dup' : 'scan';
      return { ok: true, scan };
    }
    case 'add_consumables': return E.addConsumables(user, needEst(), args);
    case 'set_norm': return E.setNorm(user, { code: String(args.code), per: args.per, qty: args.qty });
    case 'remember_rule': {
      const text = String(args.text || '').trim().slice(0, 300);
      if (!text) return { ok: false, error: 'Пустое правило' };
      (user.rules || (user.rules = [])).push(text);
      return { ok: true, number: user.rules.length, text };
    }
    case 'forget_rule': {
      const i = Number(args.number) - 1;
      if (!user.rules || !user.rules[i]) return { ok: false, error: 'Правила с таким номером нет', rules: user.rules || [] };
      const [gone] = user.rules.splice(i, 1);
      return { ok: true, removed: gone };
    }
    case 'set_estimate_info': {
      const est = needEst();
      for (const k of ['name', 'client', 'address', 'date', 'comment']) if (typeof args[k] === 'string' && args[k].trim()) est[k] = args[k].trim();
      E.touch(est);
      return { ok: true, name: est.name, client: est.client, address: est.address, date: est.date };
    }
    case 'new_estimate': {
      const est = E.newEstimate(args.name);
      if (args.client) est.client = String(args.client);
      if (args.address) est.address = String(args.address);
      user.estimates[est.id] = est;
      user.activeId = est.id;
      ctx.createdEstimateId = est.id;
      return { ok: true, name: est.name };
    }
    case 'switch_estimate': {
      const q = String(args.query || '').toLowerCase();
      const hit = Object.values(user.estimates).find((e) => [e.name, e.client, e.address].some((s) => (s || '').toLowerCase().includes(q)));
      if (!hit) return { ok: false, error: 'Смета не найдена', available: Object.values(user.estimates).map((e) => e.name) };
      user.activeId = hit.id;
      return { ok: true, name: hit.name, total: E.totals(user, hit).total };
    }
    case 'clear_estimate': {
      if (!args.confirm) return { ok: false, error: 'Нужно явное подтверждение пользователя' };
      const est = needEst();
      est.quantities = {};
      est.adjustments = [];
      E.touch(est);
      return { ok: true };
    }
    case 'set_adjustment': {
      const est = needEst();
      E.setAdjustment(est, String(args.label), Number(args.percent) || 0);
      return { ok: true, adjustments: E.totals(user, est).adjustments };
    }
    case 'add_custom_item': return E.addCustomItem(user, args);
    case 'set_item_price': return E.setPrice(user, String(args.code), args.price);
    default: return { ok: false, error: `Неизвестная функция ${name}` };
  }
}

// Служебные пометки в ответе — всегда мусор (их может «сымитировать» модель): вырезаем.
const stripService = (s) => s.replace(/\n?[ \t]*\[служебно[^\n]*/giu, '').trim();
const clean = (s) => stripService(s).replace(/\*\*/g, '').replace(/`/g, '').replace(/^#+\s*/gm, '').trim();

// Утверждение «внёс/добавил/…» в ответе без единого вызова функции = выдумка.
const CLAIM = /(?<![а-яё])(добавил[аи]?|внёс|внес|внесла|установил[аи]?|убрал[аи]?|исправил[аи]?|обновил[аи]?|поставил[аи]?|пересчитал[аи]?)(?![а-яё])/iu;

/**
 * @param {object} user  данные пользователя из store
 * @param {{text?: string, images?: {mimeType: string, data: Buffer}[]}} input
 * @returns {{reply: string, changed: boolean, undo: () => void}}
 */
export async function runAgent(userId, user, { text = '', images = [], photoIds = [] }) {
  const estBefore = E.activeEstimate(user);
  const prevActiveId = user.activeId;
  const snapBefore = estBefore ? E.snapshot(estBefore) : null;
  const ctx = { createdEstimateId: null, images, photoIds, forcedReply: null, forcedKind: null };
  let changed = false;

  const hist = user.history || (user.history = []);
  const pending = user.pending || [];
  const contents = hist.map((h) => ({ role: h.role, parts: [{ text: stripService(h.text) }] }));
  const parts = [];
  for (const img of images) parts.push({ inlineData: { mimeType: img.mimeType, data: img.data.toString('base64') } });
  const own = text || (images.length ? 'Это фото рукописного списка работ. Прочитай и внеси в смету.' : '');
  // Сообщения, на которые бот не успел ответить из-за сбоя, не теряем.
  const lead = pending.length
    ? `(Ранее пользователь написал, но обработать не удалось из-за сбоя:\n${pending.map((t) => `— ${t}`).join('\n')}\nУчти это вместе с новым сообщением.)\n\n`
    : '';
  parts.push({ text: lead + own });
  contents.push({ role: 'user', parts });
  // Если дальше что-то упадёт — сообщение останется в «зависших».
  user.pending = [...pending, (images.length ? '[фото] ' : '') + own].slice(-5);

  let reply = '';
  let guarded = false;
  const touched = [];
  let marked = null;
  const undo = () => {
    if (marked) marked.applied = null;
    if (ctx.createdEstimateId) delete user.estimates[ctx.createdEstimateId];
    user.activeId = prevActiveId;
    const est = E.activeEstimate(user);
    if (est && snapBefore) E.restore(est, snapBefore);
  };
  try {
  for (let step = 0; step < 8; step++) {
    const data = await generate({
      systemInstruction: { parts: [{ text: systemPrompt(user, E.activeEstimate(user)) }] },
      contents,
      tools: [{ functionDeclarations: TOOLS }],
      generationConfig: { temperature: 0.2 }
    });
    const cand = data.candidates?.[0];
    const modelParts = cand?.content?.parts || [];
    const calls = modelParts.filter((p) => p.functionCall);
    const said = modelParts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim();
    if (!calls.length && !guarded && touched.length === 0 && CLAIM.test(said)) {
      // Модель заявила об изменении, не вызвав ни одной функции — возвращаем её на землю один раз.
      guarded = true;
      contents.push({ role: 'model', parts: modelParts.length ? modelParts : [{ text: said }] });
      contents.push({ role: 'user', parts: [{ text: '(служебно) В этом ответе ты не вызвал ни одной функции, значит в смете НИЧЕГО не изменилось. Если нужно что-то внести — вызови функции сейчас. Если нет — перепиши ответ без утверждений, что ты что-то внёс.' }] });
      continue;
    }
    if (!calls.length) {
      reply = said || (data.promptFeedback?.blockReason ? 'Не смог обработать это сообщение. Попробуйте переформулировать.' : '');
      break;
    }
    // Возвращаем ответ модели как есть (с подписями мыслей), затем результаты функций.
    contents.push({ role: 'model', parts: modelParts });
    const responses = [];
    for (const p of calls) {
      const { name, args = {} } = p.functionCall;
      let result;
      try { result = await runTool(user, name, args, ctx); } catch (e) { result = { ok: false, error: String(e.message || e) }; }
      if (result.ok && !['switch_estimate', 'analyze_site_photo'].includes(name)) changed = true;
      touched.push({ name, args, ok: !!result.ok });
      (user.log || (user.log = [])).push(`${name}(${JSON.stringify(args).slice(0, 120)}) → ${result.ok ? 'ok' : 'ошибка'}`);
      user.log = user.log.slice(-30);
      const est = E.activeEstimate(user);
      if (est && result && typeof result === 'object' && name !== 'analyze_site_photo') result.estimate_total_now = E.totals(user, est).total;
      responses.push({ functionResponse: { name, response: { result } } });
    }
    // Разбор фото: ответ уже готов (формирует код), лишний вызов модели не нужен.
    if (ctx.forcedReply) {
      // Разбор с подписью: подпись — это указание, ИИ выполняет её на следующем шаге; готовый разбор — запасной ответ.
      if (ctx.forcedKind === 'scan' && text.trim()) { ctx.scanReply = ctx.forcedReply; ctx.forcedReply = null; } else { reply = ctx.forcedReply; break; }
    }
    contents.push({ role: 'user', parts: responses });
  }

  } catch (e) {
    undo(); // сбой на середине: иначе повтор запроса удвоит уже внесённое
    throw e;
  }

  // Разбор фото внесён словами («тут монтаж мой») — запоминаем, чтобы то же фото не внеслось второй раз.
  const ADDS = ['add_item', 'set_item_qty', 'apply_combo', 'add_consumables'];
  const added = touched.some((t) => t.ok && ADDS.includes(t.name));
  if (user.siteScan && !user.siteScan.applied && added) {
    recordScan(E.activeEstimate(user), user.siteScan, 'words');
    marked = user.siteScan;
  }
  let scanned = ctx.forcedKind;
  if (ctx.scanReply) {
    if (added) scanned = undefined; // подпись выполнена — обычный ответ со сметой
    else { reply = reply ? `${reply}\n\n${ctx.scanReply}` : ctx.scanReply; scanned = 'scan'; }
  }

  if (!reply) reply = changed ? 'Готово, внёс.' : 'Не понял, уточните, пожалуйста.';
  reply = clean(reply);

  hist.push({ role: 'user', text: (images.length ? '[фото] ' : '') + (lead + own) });
  hist.push({ role: 'model', text: reply });
  user.history = hist.slice(-HISTORY_LIMIT);
  user.pending = [];

  return { reply, changed, undo, scanned };
}

export function resetHistory(user) {
  user.history = [];
  user.pending = [];
  user.siteScan = null;
}
// Пометка в памяти (например, «пользователь отменил изменение»), чтобы ИИ не опирался на отменённое.
export function noteHistory(user, text) {
  user.history = [...(user.history || []), { role: 'user', text: `(служебно) ${text}` }, { role: 'model', text: 'Принято.' }].slice(-HISTORY_LIMIT);
}
export { stateText };
