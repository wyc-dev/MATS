// ─── The exam papers of a proposed program ───
// Runs in the copy the workshop has made (workshop.ts), as a program of its own:
// it writes the questions as the changed program would put them. Asked and marked
// they are by the present program, which a proposal cannot touch.

import { editionFor, handbook } from '../team/handbook.ts';
import { paperOf, type Paper } from '../team/training.ts';
import type { Member } from '../team/types.ts';

export interface PapersWanted {
  seed: number;
  now: number;
  /** `edition`: of the page the notes were made for. */
  members: Array<{ member: Member; notes: readonly string[]; edition: string; atOnce: number }>;
}
export interface Papers {
  papers: Array<Paper & { member: Member }>;
}

export function writePapers({ seed, now, members }: PapersWanted): Papers {
  return {
    papers: members.map(({ member, notes, edition, atOnce }) => {
      // Notes are made for one edition of the page. With another one the agent begins without (fit.ts).
      const own = editionFor(handbook(), member) === edition ? notes : [];
      return { member, ...paperOf({ member, seed, now, notes: own, atOnce }) };
    }),
  };
}

const wanted = process.env['MATS_PAPER'];
if (wanted) process.stdout.write(`\n${JSON.stringify(writePapers(JSON.parse(wanted) as PapersWanted))}`);
