#!/usr/bin/env node
// Gets the newest MATS from GitHub:   npm run update
//
// Your trades, settings and keys, and what the agents have learnt, are in `data`
// and `.env`: nothing here touches them. Changes MATS has made to its own program
// were made for the version before; the new one takes their place.

import { addressOfMats, changeUpgrades, followsMats, git, isMats, MATS_ITSELF, say, stop } from './common.mjs';

if (!followsMats()) {
  stop('There is no git here that could update MATS.', 'Download it again from https://github.com/wyc-dev/MATS and put it over this folder: your trades and settings stay.');
}
if (await isMats(addressOfMats())) stop('MATS is running. Turn it off first (Ctrl+C in its window, or the power button on the page).');

say('  Looking for a newer MATS …');
if (git('fetch', '--quiet') === null) stop('GitHub could not be reached. Try again later.');
const newer = git('rev-list', '--count', 'HEAD..@{upstream}');
if (newer === null) stop('This folder follows no version on GitHub.');
if (newer === '0') {
  say('  You have the newest MATS.\n');
  process.exit(0);
}

const changed = git('status', '--porcelain', '--untracked-files=no');
if (changed !== '') stop('You have changed files of MATS yourself. Commit or undo these changes, then try again:', ...changed.split('\n').slice(0, 12));

const authors = git('log', '--format=%ae', '@{upstream}..HEAD').split('\n').filter(Boolean);
if (authors.every((who) => who === MATS_ITSELF)) {
  const own = authors.length > 0;
  // The way back, should you want it: git reset --hard mats/before-update
  if (own) git('branch', '--force', 'mats/before-update');
  // Not --hard: that would write over a file of yours that stands where the new version has one of its own.
  if (git('reset', '--keep', '--quiet', '@{upstream}') === null) stop('The new version could not be put in place, and nothing has changed.', 'Is there a file of yours with the name of a new one? "git reset --keep @{upstream}" says which.');
  if (own) changeUpgrades((step) => step.kind === 'code' && ['trial', 'kept'].includes(step.state) && Object.assign(step, { state: 'back', why: 'update' }));
} else if (git('merge', '--no-edit', '--quiet', '@{upstream}') === null) {
  git('merge', '--abort');
  stop('Your own changes and the new version change the same lines. Nothing has changed; "git merge" shows where.');
}
say('  Done. Start it with "npm start".\n');
