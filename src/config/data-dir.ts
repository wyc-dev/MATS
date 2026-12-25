// Where MATS keeps what it learned and what the user chose.
// MATS_DATA_DIR moves it, so that tests never write into the owner's real data.

import { join, resolve } from 'node:path';

export function dataPath(...parts: string[]): string {
  const root = process.env['MATS_DATA_DIR']?.trim();
  return join(root ? resolve(root) : join(process.cwd(), 'data'), ...parts);
}
