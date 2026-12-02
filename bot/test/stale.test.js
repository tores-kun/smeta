import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { staleKeyboards } from '../src/stale.js';

test('кнопки снимаются с предыдущего сообщения, а не с текущего', async () => {
  const calls = [];
  let n = 0;
  const prev = async (method, payload) => { calls.push([method, payload.message_id]); return { ok: true, result: { message_id: ++n } }; };
  const t = staleKeyboards();
  const kb = { inline_keyboard: [[{ text: 'a', callback_data: 'a' }]] };
  await t(prev, 'sendMessage', { chat_id: 1, text: 'x', reply_markup: kb });
  await t(prev, 'sendMessage', { chat_id: 1, text: 'без кнопок' });
  await t(prev, 'sendMessage', { chat_id: 1, text: 'y', reply_markup: kb });
  await t(prev, 'editMessageText', { chat_id: 1, message_id: 3, text: 'правка того же', reply_markup: kb });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls.filter((c) => c[0] === 'editMessageReplyMarkup'), [['editMessageReplyMarkup', 1]]);
  await t(prev, 'sendMessage', { chat_id: 2, text: 'другой чат', reply_markup: kb });
  assert.equal(calls.filter((c) => c[0] === 'editMessageReplyMarkup').length, 1, 'чаты не мешают друг другу');
});
