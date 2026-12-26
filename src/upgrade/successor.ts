// ─── Is there a newer one of the same kind? ───
// An AI program lists the models it has today. The successor of a model has the
// same name with a higher number: "gemini-4-hydrogen-medium" and a
// "gemini-4.5-hydrogen-medium", never "gemini-4-neon-medium", which is another kind.

export interface ModelName {
  /** Everything that is no version and no date: "deepseek v flash cloud". */
  kind: string;
  /** [4, 1] */
  version: number[];
  /** Day of the edition, when the name has one. */
  dated: string;
}

const DATE = /(?<![\d.])(20\d{2}-\d{2}-\d{2}|20\d{6}|\d{4})(?![\d.])/;

export function readName(id: string): ModelName {
  const dated = DATE.exec(id)?.[1] ?? '';
  const version: number[] = [];
  const kind: string[] = [];
  for (const part of id.toLowerCase().replace(dated, '').split(/[^a-z0-9.]+/)) {
    // "4", "5.3", "v4.1", "k2.6", "llama4", but not "31b": that is a size.
    const [, word, number] = /^([a-z]*)(\d+(?:\.\d+)*)$/.exec(part) ?? [];
    if (number) version.push(...number.split('.').map(Number));
    const left = number ? word : part.replace(/\.+$/, '');
    if (left) kind.push(left);
  }
  return { kind: kind.join(' '), version, dated };
}

/** Above zero when `a` is the newer one. */
function compare(a: ModelName, b: ModelName): number {
  for (let i = 0; i < Math.max(a.version.length, b.version.length); i++) {
    const step = (a.version[i] ?? 0) - (b.version[i] ?? 0);
    if (step !== 0) return step;
  }
  return 0;
}

/** The newest model of the same kind; null when the present one is the newest. */
export function successorOf(model: string, offered: readonly string[]): string | null {
  const now = readName(model);
  if (now.version.length === 0) return null;
  const newer = offered
    .map((id) => ({ id, name: readName(id) }))
    .filter(({ name }) => name.kind === now.kind && compare(name, now) > 0)
    // Of the same version the one without a date: it stays up to date by itself.
    .sort((a, b) => compare(b.name, a.name) || a.name.dated.length - b.name.dated.length || b.name.dated.localeCompare(a.name.dated));
  return newer[0]?.id ?? null;
}
