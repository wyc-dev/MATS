#!/usr/bin/env node
// Gets the newest MATS from GitHub:   npm run update
//
// Your trades, settings and keys, and what the agents have learnt, are in `data`
// and `.env`: nothing here touches them. Changes MATS has made to its own program
// were made for the version before; the new one takes their place.

import { addressOfMats, changeUpgrades, followsMats, git, isMats, MATS_ITSELF, say, stop } from './common.mjs';
import { t } from './words.mjs';

if (!followsMats()) stop(t('new_noGit'), t('new_noGitHow'));
if (await isMats(addressOfMats())) stop(t('new_running'));

say(`  ${t('new_looking')}`);
if (git('fetch', '--quiet') === null) stop(t('new_offline'));
const newer = git('rev-list', '--count', 'HEAD..@{upstream}');
if (newer === null) stop(t('new_noVersion'));
if (newer === '0') {
  say(`  ${t('new_newest')}\n`);
  process.exit(0);
}

const changed = git('status', '--porcelain', '--untracked-files=no');
if (changed !== '') stop(t('new_ownChanges'), ...changed.split('\n').slice(0, 12));

const authors = git('log', '--format=%ae', '@{upstream}..HEAD').split('\n').filter(Boolean);
if (authors.every((who) => who === MATS_ITSELF)) {
  const own = authors.length > 0;
  // The way back, should you want it: git reset --hard mats/before-update
  if (own) git('branch', '--force', 'mats/before-update');
  // Not --hard: that would write over a file of yours that stands where the new version has one of its own.
  if (git('reset', '--keep', '--quiet', '@{upstream}') === null) stop(t('new_notPlaced'), t('new_notPlacedHow'));
  if (own) changeUpgrades((step) => step.kind === 'code' && ['trial', 'kept'].includes(step.state) && Object.assign(step, { state: 'back', why: 'update' }));
} else if (git('merge', '--no-edit', '--quiet', '@{upstream}') === null) {
  git('merge', '--abort');
  stop(t('new_same'));
}
say(`  ${t('new_done')}\n`);
