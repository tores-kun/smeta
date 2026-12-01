import { transcribeWithGroq } from './groq.js';
import { transcribeWithGemini } from './gemini.js';

// Подсказка Whisper'у: слова, которые он иначе исказит.
export const STT_HINT =
  'Смета электрика: штроба, штробление, подрозетник, монтажная коробка, розетка, выключатель, ' +
  'проходной выключатель, диммер, светильник точечный, люстра, бра, Армстронг, щит, автомат, УЗО, ' +
  'дифавтомат, кабель ВВГнг, гофра, кабель-канал, короб, тёплый пол, терморегулятор, ' +
  'г/силикат, газосиликат, пеноблок, кирпич, бетон, слаботочка, витая пара, интернет-розетка, ' +
  'телевизионная розетка, вытяжка, заземление, ввод в дом, метров, штук, точек.';

export async function transcribe(buf) {
  if (process.env.GROQ_API_KEY) {
    try {
      return await transcribeWithGroq(buf, STT_HINT);
    } catch (e) {
      console.warn('Groq STT не сработал, пробую Gemini:', e.message);
    }
  }
  return transcribeWithGemini(buf, 'audio/ogg', STT_HINT);
}
