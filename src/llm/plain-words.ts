// ─── The AI's reasons in plain words ───
// The agents write for each other: English, full of trading terms. The
// dashboard is read by people who may never have traded.

import type { LLMProvider } from './provider.ts';

export const PLAIN_LANGUAGES = {
  en: 'English',
  zh: 'Traditional Chinese as written in Taiwan',
} as const;

export type PlainLanguage = keyof typeof PLAIN_LANGUAGES;

export const MAX_NOTES = 20;
export const MAX_NOTE_CHARS = 6_000;
const REMEMBERED = 400;

const instructions = (language: string) => `You explain the notes of an AI trading team to someone who has never traded.
Rewrite every note in ${language}, in one or two short sentences of at most 60 words together.
Say what the note concludes and the one or two facts behind it. The reader sees who wrote the note: do not write "the team decides".
Use everyday words: no trading terms, no abbreviations, no names of internal parts, no words in capitals.
Name a market the way people know it (Bitcoin, Nvidia, gold).
Take prices and percentages from the note and write them the usual way: $49,424 for $49424.00, "a drop of 0.7%" without a minus sign.
Add nothing that is not in the note. No advice, no promise.
Answer with JSON only: {"notes": ["first note", "second note"]}, in the same order and the same number.`;

/** Every note, or an error: half an answer would put a reason beside the wrong market. */
export function readNotes(answer: string, expected: number): string[] {
  const json = answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1);
  const notes = (JSON.parse(json) as { notes?: unknown }).notes;
  if (!Array.isArray(notes) || notes.length !== expected || !notes.every((n) => typeof n === 'string' && n.trim())) {
    throw new Error('The AI did not explain every note');
  }
  return notes.map((n: string) => n.trim());
}

/** Asks one question for all notes together, and never twice for the same note. */
export class PlainWords {
  private readonly known = new Map<string, Promise<string>>();

  constructor(private readonly ask: LLMProvider['chat']) {}

  async explain(notes: readonly string[], language: PlainLanguage, model: string): Promise<string[]> {
    const key = (note: string) => `${language}\n${note}`;
    const fresh = [...new Set(notes)].filter((note) => !this.known.has(key(note)));
    if (fresh.length > 0) {
      const answer = this.ask({
        messages: [
          { role: 'system', content: instructions(PLAIN_LANGUAGES[language]) },
          { role: 'user', content: JSON.stringify({ notes: fresh }) },
        ],
        temperature: 0.2,
        model,
        agentRole: 'terminal_agent',
        responseFormat: 'json',
        timeoutMs: 90_000,
      }).then((response) => readNotes(response.content, fresh.length));
      fresh.forEach((note, i) => {
        const one = answer.then((all) => all[i]!);
        // A question that failed may be asked again.
        one.catch(() => this.known.delete(key(note)));
        this.known.set(key(note), one);
      });
      for (const old of [...this.known.keys()].slice(0, Math.max(0, this.known.size - REMEMBERED))) this.known.delete(old);
    }
    return Promise.all(notes.map((note) => this.known.get(key(note)) ?? Promise.reject(new Error('Too many notes at once'))));
  }
}
