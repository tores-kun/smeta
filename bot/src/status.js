// Сообщение о ходе долгой операции: показываем «⏳ Разбираю фото… 15 с», обновляем счётчик
// и в конце ЗАМЕНЯЕМ его готовым ответом (если сообщение уже показано) — вместо минут мигающего «печатает».
// io — тонкая обёртка над Telegram: { typing(), send(text, opts) -> id, edit(id, text, opts), del(id) }.
export function startStatus(io, label, { delayMs = 5000, tickMs = 10000 } = {}) {
  const t0 = Date.now();
  let msgId = null;
  let sending = null;
  let done = false;

  const typing = () => Promise.resolve(io.typing()).catch(() => {});
  typing();
  const typingTimer = setInterval(typing, 4500);

  const show = () => {
    if (done) return;
    sending = Promise.resolve(io.send(`${label}… ⏳`)).then((id) => { msgId = id; }).catch(() => {});
  };
  const firstTimer = setTimeout(show, delayMs);
  const tickTimer = setInterval(async () => {
    if (msgId == null || done) return;
    try { await io.edit(msgId, `${label}… ${Math.round((Date.now() - t0) / 1000)} с`); } catch { /* не критично */ }
  }, tickMs);

  return {
    elapsed: () => Date.now() - t0,
    // Отдаёт итоговое сообщение: правит статус, а если не вышло (или статуса не было) — шлёт новое.
    async finish(text, opts) {
      done = true;
      clearTimeout(firstTimer);
      clearInterval(tickTimer);
      clearInterval(typingTimer);
      if (sending) await sending;
      if (msgId != null) {
        try { await io.edit(msgId, text, opts); return; } catch { try { await io.del(msgId); } catch { /* ignore */ } }
      }
      await io.send(text, opts);
    }
  };
}
