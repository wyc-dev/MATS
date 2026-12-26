#!/usr/bin/env node
// Starts MATS: installs what is missing, builds the dashboard when it changed,
// opens it in the browser, and starts MATS again if it ever crashes.
//
//   npm start              a quiet window; the details go to logs/mats.log
//   npm start -- --log     the details in the window as well
//   --prepare              only install what is missing (used by `npm run dev`)

import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { becomeClone } from './clone.mjs';
import { addressOfMats, changeUpgrades, followsMats, git, isMats, port, ROOT, say, stop } from './common.mjs';

const UI = join(ROOT, 'ui');
const LOG = join(ROOT, 'logs', 'mats.log');
const LOG_LIMIT = 20 * 1024 * 1024;
const NODE_NEEDED = 22;
/** What MATS itself ends with. */
const TURNED_OFF = 0;
const PORT_TAKEN = 3;
const BAD_SETTING = 4;
const AGAIN = 42;

const showLog = process.argv.includes('--log');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** npm, the way it was started: on Windows `npm` alone is not a program. */
function npm(...args) {
  const self = process.env.npm_execpath;
  return self && /npm-cli\.[cm]?js$/.test(self)
    ? spawnSync(process.execPath, [self, ...args], { cwd: ROOT, encoding: 'utf-8' })
    : spawnSync('npm', args, { cwd: ROOT, encoding: 'utf-8', shell: process.platform === 'win32' });
}

/** Installs a folder's packages, but only when its list of packages changed. */
function install(folder, what) {
  const wanted = createHash('sha256')
    .update(readFileSync(join(folder, 'package.json')))
    .update(readFileSync(join(folder, 'package-lock.json')))
    .digest('hex');
  const mark = join(folder, 'node_modules', '.mats-installed');
  if (existsSync(mark) && readFileSync(mark, 'utf-8') === wanted) return;

  say(`  Installing ${what} … (the first time this takes a minute or two)`);
  const done = npm('--prefix', folder, 'install', '--include=dev', '--no-save', '--no-audit', '--no-fund');
  if (done.status !== 0) {
    say(done.stderr || done.error?.message || '');
    stop(`${what} could not be installed. Is this computer online? Then start MATS again.`);
  }
  writeFileSync(mark, wanted);
}

/** What the dashboard is built of: every file with its size and time. */
function sources() {
  const all = createHash('sha256');
  const read = (name) => {
    const info = statSync(join(UI, name), { throwIfNoEntry: false });
    if (info?.isDirectory()) for (const inside of readdirSync(join(UI, name)).sort()) read(join(name, inside));
    else if (info) all.update(`${name} ${info.size} ${info.mtimeMs}\n`);
  };
  for (const name of ['src', 'public', 'index.html', 'package.json', 'vite.config.ts']) read(name);
  return all.digest('hex');
}

/** Not "older than its sources": the files of an update carry the time at which they were written, not at which they came. */
function buildDashboard() {
  const mark = join(UI, 'dist', '.built-from');
  const now = sources();
  if (existsSync(mark) && readFileSync(mark, 'utf-8') === now) return;

  say('  Building the dashboard …');
  const done = spawnSync(process.execPath, [join(UI, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: UI, encoding: 'utf-8' });
  if (done.status === 0) return writeFileSync(mark, now);
  say(done.stderr || done.error?.message || '');
  if (!existsSync(join(UI, 'dist', 'index.html'))) stop('The dashboard could not be built. The lines above say why.');
  say('  The dashboard could not be built, so you see the one from before.');
}

function openBrowser(address) {
  if (process.env.MATS_AUTO_OPEN_BROWSER === '0') return;
  const [file, ...args] =
    process.platform === 'darwin' ? ['open', address] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', address] : ['xdg-open', address];
  execFile(file, args, () => {});
}

/** Everything MATS writes goes into one file, which starts again when it is full. */
function logFile() {
  mkdirSync(dirname(LOG), { recursive: true });
  let size = 0;
  let recent = '';
  let file;
  const next = () => {
    file?.end();
    if (existsSync(LOG)) renameSync(LOG, LOG.replace('.log', '.previous.log'));
    file = createWriteStream(LOG);
    size = 0;
  };
  next();
  return {
    write(chunk) {
      if (showLog) process.stdout.write(chunk);
      const text = String(chunk).replace(/\x1b\[[0-9;]*m/g, '');
      size += text.length;
      if (size > LOG_LIMIT) next();
      file.write(text);
      recent = (recent + text).slice(-4_000);
    },
    lastLines: (count) => recent.trim().split('\n').slice(-count),
  };
}

/** Says so when a newer MATS is out. Fetching it stays the user's decision: this program can hold a trading key. */
function lookForUpdate() {
  if (!followsMats()) return;
  execFile('git', ['fetch', '--quiet'], { cwd: ROOT, timeout: 30_000 }, (err) => {
    if (!err && Number(git('rev-list', '--count', 'HEAD..@{upstream}')) > 0) say('  A newer MATS is out. To get it: stop MATS, type "npm run update", and start it again.\n');
  });
}

/** What MATS has changed about its own program must not keep it from starting. True when something was taken back. */
function takeBackUpgrade() {
  let done = false;
  changeUpgrades((step) => {
    if (step.kind !== 'code' || step.state !== 'trial') return false;
    if (git('revert', '-m', '1', '--no-edit', step.after) === null) {
      git('revert', '--abort');
      return false;
    }
    done = true;
    return Object.assign(step, { state: 'back', why: 'crash' });
  });
  return done;
}

async function run(address) {
  const log = logFile();
  let child;
  let stopping = false;
  // Ctrl+C reaches MATS by itself; this program only waits until it has saved everything.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      if (!stopping) say('\n  Saving and stopping …');
      stopping = true;
      if (signal === 'SIGTERM') child?.kill(signal);
    });
  }
  // The window was closed: there is nobody left to tell.
  process.stdout.on('error', () => {});

  for (let first = true, quick = 0; ; first = false) {
    const began = Date.now();
    child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: ROOT,
      // MATS_KEEPER: somebody is here to start it again after it has upgraded itself.
      env: { ...process.env, MATS_KEEPER: '1', MATS_AUTO_OPEN_BROWSER: first ? (process.env.MATS_AUTO_OPEN_BROWSER ?? '1') : '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', log.write);
    child.stderr.on('data', log.write);
    let code;
    const ended = new Promise((done) => child.once('close', (number) => done((code = number ?? 1))));

    if (first) {
      while (code === undefined && !(await isMats(address))) await Promise.race([pause(500), ended]);
      if (code === undefined) {
        say(`\n  MATS is running.\n`);
        say(`  Dashboard   ${address}  (opens by itself)`);
        say('  To stop     press Ctrl+C here, or use the power button in the dashboard');
        say(`  Details     ${LOG}\n`);
        say('  Keep this window open. MATS works only while this computer is awake.\n');
        lookForUpdate();
      }
    }
    await ended;

    if (code === TURNED_OFF || stopping) return say('  MATS is off.\n');
    if (code === PORT_TAKEN) {
      stop(`Another program already uses port ${port()}.`, 'Close it, or write API_PORT=3457 into the file .env, and start MATS again.');
    }
    if (code === BAD_SETTING) stop('The file .env has a mistake. Correct it, or delete the line, and start MATS again:', ...log.lastLines(4));
    if (code === AGAIN) {
      say('  MATS starts again.');
      continue;
    }
    quick = Date.now() - began < 30_000 ? quick + 1 : 0;
    if (quick === 2 && takeBackUpgrade()) {
      say('  An upgrade MATS had made itself kept it from starting. It has been taken back.');
      quick = 0;
      continue;
    }
    if (quick >= 3) stop('MATS cannot start. These are its last words:', ...log.lastLines(8), '', `Everything it wrote: ${LOG}`);
    say('  MATS stopped by surprise. It starts again in 5 seconds …');
    await pause(5_000);
  }
}

if (Number(process.versions.node.split('.')[0]) < NODE_NEEDED) {
  stop(`MATS needs Node.js ${NODE_NEEDED} or newer; this computer has ${process.versions.node}.`, 'Get it from https://nodejs.org and start MATS again.');
}
becomeClone();
install(ROOT, 'MATS');
install(UI, 'the dashboard');

if (!process.argv.includes('--prepare')) {
  const address = addressOfMats();
  if (await isMats(address)) {
    say(`\n  MATS is already running: ${address}\n`);
    openBrowser(address);
  } else {
    buildDashboard();
    say('  Starting MATS …');
    await run(address);
  }
}
