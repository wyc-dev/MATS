// ─── The JSON in an AI's answer ───
// Models wrap it in fences, put words around it, leave a comma too many or stop
// in the middle. What is complete is used; nothing is made up.

type Json = Record<string, unknown>;

/** `end` is where the object closes, `cuts` are the places where a cut-off text can be ended cleanly. */
function scan(text: string, start: number): { end: number | null; cuts: Array<{ at: number; open: string }> } {
  const cuts: Array<{ at: number; open: string }> = [];
  let open = '';
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') open += c;
    else if (c === '}' || c === ']') {
      open = open.slice(0, -1);
      if (!open) return { end: i + 1, cuts };
      cuts.push({ at: i + 1, open });
    } else if (c === ',') cuts.push({ at: i, open });
  }
  return { end: null, cuts };
}

function parse(text: string): Json | null {
  for (const attempt of [text, text.replace(/,(\s*[}\]])/g, '$1')]) {
    try {
      const value: unknown = JSON.parse(attempt);
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
    } catch {
      /* the next attempt, or nothing */
    }
  }
  return null;
}

const close = (open: string) => [...open].reverse().map((c) => (c === '{' ? '}' : ']')).join('');

/** The first object that has `key`; null when the answer holds none. */
export function readJsonAnswer(text: string, key: string): Json | null {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    const { end, cuts } = scan(text, start);
    if (end !== null) {
      const whole = parse(text.slice(start, end));
      if (whole && key in whole) return whole;
      continue;
    }
    for (const cut of cuts.reverse()) {
      const part = parse(text.slice(start, cut.at) + close(cut.open));
      if (part && key in part) return part;
    }
  }
  return null;
}
