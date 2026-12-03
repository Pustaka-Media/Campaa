/**
 * server/gemini.ts
 * ------------------------------------------------------------------
 * Klien Google GenAI + retry untuk error transien (503/429/jaringan).
 */
import { GoogleGenAI } from '@google/genai';

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';

export function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'kinetikflow-server',
      },
    },
  });
}

const TRANSIENT_PATTERNS = [
  '503',
  'UNAVAILABLE',
  '429',
  'RESOURCE_EXHAUSTED',
  'fetch failed',
  'ECONNRESET',
  'ETIMEDOUT',
  'socket hang up',
  'terminated',
];

export async function withGeminiRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient = TRANSIENT_PATTERNS.some((p) => msg.includes(p));
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
    }
  }
  throw lastErr;
}