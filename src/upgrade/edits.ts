// ─── What the AI may propose ───
// It never touches a file. It writes "replace this piece by that one", and MATS
// does it in a copy of the program. Open to it is only what the agents read and
// how they are told to think. Closed is everything that could move money or
// flatter the result: orders, stops, limits, the rules that bind the Leader,
// the measuring of the market, the exam, the records, and this folder.

export const OPEN_FILES = ['TEAM.md', 'src/team/briefs.ts', 'src/team/questions.ts', 'src/team/instructions.ts'] as const;
export type OpenFile = (typeof OPEN_FILES)[number];

const MOST_LINES = 400;

export interface Edit {
  file: string;
  find: string;
  replace: string;
}

export interface Proposal {
  title: string;
  why: string;
  /** The same for the owner, in the owner's language. */
  owner: string;
  edits: Edit[];
}

/** How it is asked to write. Program text in JSON would need escaping, and that goes wrong. */
export const FORM = `TITLE: <what changes, at most ten words>
WHY: <two or three sentences: which figure shows the weakness, and why this helps>
FILE: <one of the open files>
<<<<<<< FIND
<lines exactly as they stand in the file, enough of them to be found only once>
=======
<the lines that take their place>
>>>>>>> REPLACE`;

const BLOCK = /<{5,} *FIND[^\n]*\n([\s\S]*?)\n?={5,}[^\n]*\n([\s\S]*?)\n?>{5,} *REPLACE/;

/** Null when the answer does not have this form. No blocks at all means: nothing should be changed. */
export function readProposal(text: string): Proposal | null {
  const line = (label: string) => new RegExp(`^\\W*${label}\\W*:\\W*(.+)$`, 'im').exec(text)?.[1]?.trim() ?? '';
  const title = line('TITLE').slice(0, 120);
  if (!title) return null;
  const parts = text.split(/^[*\s]*FILE\s*:\s*/im).slice(1);
  const edits: Edit[] = [];
  for (const part of parts) {
    const file = part.slice(0, part.indexOf('\n')).replace(/[`*\s]/g, '');
    const blocks = [...part.matchAll(new RegExp(BLOCK, 'g'))];
    if (blocks.length === 0) return null;
    edits.push(...blocks.map(([, find, replace]) => ({ file, find: find!, replace: replace! })));
  }
  return { title, why: line('WHY').slice(0, 600), owner: line('OWNER').slice(0, 400), edits };
}

/** The files as they would be, or what is wrong with the proposal, in words the AI can work with. */
export function applyEdits(edits: readonly Edit[], read: (file: OpenFile) => string): { files: Map<OpenFile, string> } | { problem: string } {
  const files = new Map<OpenFile, string>();
  const lines = edits.reduce((sum, e) => sum + e.find.split('\n').length + e.replace.split('\n').length, 0);
  if (lines > MOST_LINES) return { problem: `The change is too large (${lines} lines). At most ${MOST_LINES}: propose the most useful part of it.` };
  for (const { file, find, replace } of edits) {
    const open = OPEN_FILES.find((f) => f === file);
    if (!open) return { problem: `"${file}" is closed. Open are only: ${OPEN_FILES.join(', ')}.` };
    const text = files.get(open) ?? read(open);
    const places = find.trim() ? text.split(find).length - 1 : 0;
    if (places !== 1) return { problem: `In ${file} this piece stands ${places} times, it has to stand there exactly once:\n${find.slice(0, 400)}` };
    // A function: "$&" in the new text is meant as it stands.
    files.set(open, text.replace(find, () => replace));
  }
  for (const [file, text] of files) if (text === read(file)) files.delete(file);
  return files.size > 0 ? { files } : { problem: 'Nothing would change: the new pieces are the same as the old ones.' };
}
