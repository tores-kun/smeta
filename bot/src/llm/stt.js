import { transcribeWithGroq, hasGroqKeys } from './groq.js';
import { transcribeWithGemini } from './gemini.js';

// Подсказка Whisper'у: слова, которые он иначе исказит. У Groq лимит на prompt — 224 токена,
// а русский текст токенизируется неэкономно, поэтому держим её короткой (~200 символов).
export const STT_HINT =
  'Смета электрика: штроба, подрозетник, розетка, выключатель, светильник, Армстронг, щит, автомат, УЗО, ' +
  'гофра, короб, тёплый пол, г/силикат, пеноблок, кирпич, бетон, метров, штук.';

export async function transcribe(buf) {
  if (hasGroqKeys()) {
    try {
      return await transcribeWithGroq(buf, STT_HINT);
    } catch (e) {
      console.warn('Groq STT не сработал, пробую Gemini:', e.message);
    }
  }
  return transcribeWithGemini(buf, 'audio/ogg', STT_HINT);
}
