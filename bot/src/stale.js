// Кнопки живут только под последним сообщением бота: при новом сообщении с кнопками
// снимаем их с предыдущего (иначе «Отменить» под старым ответом откатывает не то).
// Это transformer для bot.api.config.use — видит все отправки и правки.
export function staleKeyboards() {
  const last = new Map(); // chat_id -> message_id с живыми кнопками
  return async (prev, method, payload, signal) => {
    const res = await prev(method, payload, signal);
    const hasKb = payload?.reply_markup?.inline_keyboard?.length;
    if (!res.ok || !hasKb || !['sendMessage', 'editMessageText'].includes(method)) return res;
    const id = method === 'sendMessage' ? res.result.message_id : payload.message_id;
    const old = last.get(payload.chat_id);
    last.set(payload.chat_id, id);
    if (old && old !== id) {
      prev('editMessageReplyMarkup', { chat_id: payload.chat_id, message_id: old, reply_markup: { inline_keyboard: [] } }, signal).catch(() => {});
    }
    return res;
  };
}
