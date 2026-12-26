// A download from GitHub has no history, but it names the version it was made of.
// With git on this computer the folder becomes a clone like any other: then
// `npm run update` works, and what MATS improves in itself has a place to stand.
// Without git, or without GitHub, everything else works all the same.

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { changeUpgrades, git, hasGit, isClone, ROOT, say } from './common.mjs';
import { t } from './words.mjs';

const HOME = 'https://github.com/wyc-dev/MATS.git';
const BRANCH = 'MATS_Backend';
const FILE = join(ROOT, 'scripts', 'downloaded.txt');
/** Set in a history this program has made. A clone of the owner is never touched. */
const MARK = 'mats.downloaded';

export function becomeClone() {
  const version = existsSync(FILE) && /^[0-9a-f]{40}/.exec(readFileSync(FILE, 'utf-8'))?.[0];
  if (!version || !hasGit()) return;
  // Unpacked once more over the same folder: that is an update.
  const again = isClone();
  if (again && git('config', MARK) === null) return;

  say(`  ${t('win_preparing')}`);
  const done = [
    ...(again ? [] : [['init', '--quiet'], ['symbolic-ref', 'HEAD', `refs/heads/${BRANCH}`], ['config', MARK, 'true'], ['remote', 'add', 'origin', HOME]]),
    // All files of this version in one go: git would ask for them one by one, which takes minutes.
    ['fetch', '--quiet', '--no-tags', '--no-filter', '--depth=1', 'origin', version],
    // Of all others only what happened when; their files stay at GitHub until they are needed.
    ['fetch', '--quiet', '--no-tags', '--filter=blob:none', 'origin', `+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}`],
    ['reset', '--quiet', '--mixed', version],
    ['branch', '--quiet', `--set-upstream-to=origin/${BRANCH}`],
  ].every((args) => git(...args) !== null);

  if (done) {
    writeFileSync(FILE, '$Format:%H$\n');
    if (again) changeUpgrades((step) => step.kind === 'code' && ['trial', 'kept'].includes(step.state) && Object.assign(step, { state: 'back', why: 'update' }));
  } else if (!again) rmSync(join(ROOT, '.git'), { recursive: true, force: true });
}
