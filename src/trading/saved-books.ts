// ─── The books on the disk ───
// Written whole and in one step. A file that cannot be read is put aside, never
// written over: it may be all that is left of the owner's history.

import { existsSync, readFileSync, renameSync } from 'node:fs';
import { dataPath } from '../config/data-dir.ts';
import { createLogger } from '../observability/logger.ts';
import { atomicWriteFileSafe } from '../utils/concurrency.ts';
import type { Books, SavedBooks } from './books.ts';

const log = createLogger({ phase: 'books' });
// The name is older than this module; keeping it keeps the owner's trades.
const usualFile = () => dataPath('evolution', 'portfolio-state.json');

export function loadBooks(file = usualFile()): SavedBooks | null {
  if (!existsSync(file)) return null;
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as SavedBooks;
    if (![saved.balance, saved.initialBalance].every((x) => typeof x === 'number' && Number.isFinite(x))) throw new Error('the balance is missing');
    return saved;
  } catch (err) {
    const aside = file.replace(/\.json$/, `.unreadable-${Date.now()}.json`);
    renameSync(file, aside);
    log.error(`The saved trades could not be read (${err instanceof Error ? err.message : String(err)}). MATS starts with new books; the old file is kept: ${aside}`);
    return null;
  }
}

export function saveBooks(books: Books, file = usualFile()): void {
  try {
    atomicWriteFileSafe(file, JSON.stringify(books.snapshot(), null, 2));
  } catch (err) {
    log.error(`The trades could not be saved: ${err instanceof Error ? err.message : String(err)}`);
  }
}
