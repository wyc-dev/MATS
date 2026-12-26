// With a real git: the branch on which MATS tests a change of itself, the merge,
// the way back, and the update from GitHub. Every test has its own small repository.

import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTHOR, Workshop } from '../src/upgrade/workshop.ts';

let root = '';
let place = '';
const git = (args: string[], cwd = root) => execFileSync('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const write = (name: string, text: string, folder = root) => {
  mkdirSync(join(folder, name, '..'), { recursive: true });
  writeFileSync(join(folder, name), text);
};
const read = (name: string, folder = root) => readFileSync(join(folder, name), 'utf8');
const commit = (message: string, cwd = root) => {
  git(['add', '-A'], cwd);
  git(['commit', '--quiet', '-m', message], cwd);
};

beforeEach(() => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'mats-workshop-')));
  root = join(folder, 'mats');
  place = join(root, 'data', 'upgrade');
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  git(['init', '--quiet', '-b', 'main']);
  write('.gitignore', 'node_modules/\n/data/\n');
  write('TEAM.md', 'one\ntwo\nthree\n');
  write('src/a.ts', 'export const a = 1;\n');
  commit('first');
  vi.stubEnv('MATS_KEEPER', '1');
});
afterEach(() => vi.unstubAllEnvs());

/** One upgrade from the copy to the merge. */
async function upgrade(workshop: Workshop, title: string, text: string): Promise<string | null> {
  const bench = await workshop.open(`mats/${title}`);
  await bench.lay(new Map([['TEAM.md', text]]));
  await bench.commit(['TEAM.md'], title, 'why');
  const merged = await workshop.merge(bench, title);
  await workshop.close(bench);
  return merged;
}

describe('the workshop', () => {
  it('says why MATS cannot change itself here', async () => {
    const workshop = new Workshop(root, place);
    expect(await workshop.obstacle()).toBeNull();
    // Trades, keys and other files of the owner are not in git: they are no obstacle.
    write('notes.txt', 'mine');
    expect(await workshop.obstacle()).toBeNull();
    write('TEAM.md', 'one\nmine\n');
    expect(await workshop.obstacle()).toBe('own_changes');
    git(['checkout', '--quiet', '--', 'TEAM.md']);
    vi.stubEnv('MATS_KEEPER', '');
    expect(await workshop.obstacle()).toBe('no_keeper');
    git(['checkout', '--quiet', '--detach']);
    expect(await workshop.obstacle()).toBe('no_branch');
    expect(await new Workshop(join(root, 'src'), place).obstacle()).toBe('no_git');
    expect(await new Workshop(tmpdir(), place).obstacle()).toBe('no_git');
  });

  it('works in a copy, leaves the running program alone, and merges with a commit of its own', async () => {
    const workshop = new Workshop(root, place);
    const bench = await workshop.open('mats/upgrade-1');
    await bench.lay(new Map([['TEAM.md', 'one\nTWO\nthree\n'], ['src/a.ts', 'broken']]));
    await bench.lay(new Map([['TEAM.md', 'one\ntwo\nTHREE\n']]));
    // Every proposal begins with the program as it is.
    expect(read('src/a.ts', bench.folder)).toBe('export const a = 1;\n');
    expect(read('TEAM.md')).toBe('one\ntwo\nthree\n');
    await bench.commit(['TEAM.md'], 'Three is louder', 'because');
    const merged = await workshop.merge(bench, 'Three is louder');
    await workshop.close(bench);
    expect(read('TEAM.md')).toBe('one\ntwo\nTHREE\n');
    expect(git(['rev-parse', 'HEAD'])).toBe(merged);
    expect(git(['log', '-1', '--format=%an %ae %s'])).toBe(`${AUTHOR.name} ${AUTHOR.email} MATS upgrades itself: Three is louder`);
    expect(git(['log', '-1', '--format=%P']).split(' ')).toHaveLength(2);
    expect(git(['branch', '--format=%(refname:short)'])).toBe('main');
    expect(existsSync(place)).toBe(false);
    expect(git(['status', '--porcelain'])).toBe('');
  });

  it('does not merge over a change the owner has made meanwhile', async () => {
    const workshop = new Workshop(root, place);
    const bench = await workshop.open('mats/upgrade-1');
    await bench.lay(new Map([['TEAM.md', 'x\n']]));
    await bench.commit(['TEAM.md'], 'x', 'y');
    write('src/a.ts', 'export const a = 2;\n');
    expect(await workshop.merge(bench, 'x')).toBeNull();
    commit('mine');
    expect(await workshop.merge(bench, 'x')).toBeNull();
    expect(read('TEAM.md')).toBe('one\ntwo\nthree\n');
  });

  it('takes one upgrade back and keeps the later ones; not when a later one stands on it', async () => {
    const workshop = new Workshop(root, place);
    const first = await upgrade(workshop, 'first', 'ONE\ntwo\nthree\n');
    write('src/a.ts', 'export const a = 3;\n');
    commit('mine');
    expect(await workshop.takeBack(first!)).toBe(true);
    expect(read('TEAM.md')).toBe('one\ntwo\nthree\n');
    expect(read('src/a.ts')).toBe('export const a = 3;\n');

    const second = await upgrade(workshop, 'second', 'one\nTWO\nthree\n');
    await upgrade(workshop, 'third', 'one\nTWO!\nthree\n');
    expect(await workshop.takeBack(second!)).toBe(false);
    expect(read('TEAM.md')).toBe('one\nTWO!\nthree\n');
    expect(git(['status', '--porcelain'])).toBe('');
    expect(await workshop.takeBack('0'.repeat(40))).toBe(false);
  });

  it('cleans up after a test that was cut short, and runs no hook of the owner', async () => {
    const workshop = new Workshop(root, place);
    await workshop.open('mats/upgrade-1');
    write('.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n');
    execFileSync('chmod', ['+x', join(root, '.git/hooks/pre-commit')]);
    expect(await upgrade(workshop, 'upgrade-1', 'again\n')).not.toBeNull();
    expect(read('TEAM.md')).toBe('again\n');
  });
});

/** The programs that run before MATS does, and the words they say. */
const REPOSITORY = fileURLToPath(new URL('..', import.meta.url));
const putScripts = (folder: string) => {
  for (const part of ['scripts', 'src/words']) cpSync(join(REPOSITORY, part), join(folder, part), { recursive: true });
};
const IN_ENGLISH = { LC_ALL: 'en_US.UTF-8' };

describe('npm run update', () => {
  let home = '';
  /** An installation that follows `root`, as if that were GitHub. */
  beforeEach(() => {
    putScripts(root);
    commit('scripts');
    home = join(root, '..', 'home');
    git(['clone', '--quiet', root, home]);
    mkdirSync(join(home, 'data', 'evolution'), { recursive: true });
    write('data/evolution/upgrades.json', JSON.stringify({ steps: [{ id: 1, kind: 'code', state: 'trial', title: 'x' }, { id: 2, kind: 'model', state: 'trial' }], lookedAt: 5 }), home);
  });
  const update = () => spawnSync(process.execPath, ['scripts/update.mjs'], { cwd: home, encoding: 'utf8', env: { ...process.env, ...IN_ENGLISH, API_PORT: '9', MATS_ENV_FILE: 'none', MATS_DATA_DIR: '' } });
  const steps = () => (JSON.parse(read('data/evolution/upgrades.json', home)) as { steps: Array<{ state: string; why?: string }> }).steps;
  const news = () => {
    write('src/a.ts', 'export const a = 9;\n');
    commit('news');
  };

  it('says so when there is nothing newer, and fetches what is', () => {
    expect(update()).toMatchObject({ status: 0, stdout: expect.stringContaining('You have the newest MATS') as string });
    news();
    expect(update()).toMatchObject({ status: 0, stdout: expect.stringContaining('Done') as string });
    expect(read('src/a.ts', home)).toBe('export const a = 9;\n');
    expect(steps()[0]).toEqual({ id: 1, kind: 'code', state: 'trial', title: 'x' });
  });

  it('writes over no file of the owner that stands where the new version has one', () => {
    write('docs/new.md', 'theirs\n');
    commit('a new file');
    write('docs/new.md', 'mine\n', home);
    const before = git(['rev-parse', 'HEAD'], home);
    expect(update()).toMatchObject({ status: 1, stdout: expect.stringContaining('nothing has changed') as string });
    expect([read('docs/new.md', home), git(['rev-parse', 'HEAD'], home)]).toEqual(['mine\n', before]);
  });

  it('touches nothing when MATS was only put into the folder of something else', async () => {
    const other = join(root, '..', 'other');
    git(['init', '--quiet', '-b', 'theirs', other]);
    write('project.txt', 'their work\n', other);
    commit('theirs', other);
    putScripts(other);
    const done = spawnSync(process.execPath, ['scripts/update.mjs'], { cwd: other, encoding: 'utf8', env: { ...process.env, ...IN_ENGLISH, API_PORT: '9', MATS_ENV_FILE: 'none', MATS_DATA_DIR: '' } });
    expect(done).toMatchObject({ status: 1, stdout: expect.stringContaining('Download it again') as string });
    expect(await new Workshop(other, join(other, 'data', 'upgrade')).obstacle()).toBe('no_git');
  });

  it('finds what MATS has written down, also where the owner has moved it to', async () => {
    write('settings', "MATS_DATA_DIR='./elsewhere'\n", home);
    write('elsewhere/evolution/upgrades.json', JSON.stringify({ steps: [{ id: 1, kind: 'code', state: 'kept' }] }), home);
    await upgrade(new Workshop(home, join(home, 'data', 'upgrade')), 'mine', 'changed\n');
    news();
    // Also when it is started from somewhere else.
    const done = spawnSync(process.execPath, [join(home, 'scripts', 'update.mjs')], { cwd: root, encoding: 'utf8', env: { PATH: process.env['PATH'], HOME: process.env['HOME'], ...IN_ENGLISH, API_PORT: '9', MATS_ENV_FILE: join(home, 'settings') } });
    expect(done).toMatchObject({ status: 0, stdout: expect.stringContaining('Done') as string });
    expect(JSON.parse(read('elsewhere/evolution/upgrades.json', home))).toEqual({ steps: [{ id: 1, kind: 'code', state: 'back', why: 'update' }] });
  });

  it('puts the new version in the place of what MATS had changed itself', async () => {
    await upgrade(new Workshop(home, join(home, 'data', 'upgrade')), 'mine', 'changed\n');
    news();
    expect(update().status).toBe(0);
    expect(read('TEAM.md', home)).toBe('one\ntwo\nthree\n');
    expect(git(['rev-parse', 'HEAD'], home)).toBe(git(['rev-parse', 'HEAD']));
    expect(git(['show', 'mats/before-update:TEAM.md'], home)).toBe('changed');
    expect(steps()).toEqual([{ id: 1, kind: 'code', state: 'back', why: 'update', title: 'x' }, { id: 2, kind: 'model', state: 'trial' }]);
  });

  it('never throws away what the owner has written', () => {
    news();
    write('TEAM.md', 'mine\n', home);
    expect(update()).toMatchObject({ status: 1, stdout: expect.stringContaining('You have changed files') as string });
    expect(read('TEAM.md', home)).toBe('mine\n');
    commit('mine', home);
    expect(update().status).toBe(0);
    expect(read('TEAM.md', home)).toBe('mine\n');
    expect(read('src/a.ts', home)).toBe('export const a = 9;\n');
    write('TEAM.md', 'theirs\n');
    commit('theirs');
    expect(update()).toMatchObject({ status: 1, stdout: expect.stringContaining('change the same lines') as string });
    expect(read('TEAM.md', home)).toBe('mine\n');
    expect(git(['status', '--porcelain'], home)).toBe('');
  });
});

describe('a download without a history', () => {
  let folder = '';
  let github = '';
  const env = () => ({
    ...process.env,
    ...IN_ENGLISH,
    MATS_DATA_DIR: '',
    MATS_ENV_FILE: 'none',
    API_PORT: '9',
    // Where git looks when the program says "github.com".
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${github}.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/wyc-dev/MATS.git',
  });
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd: folder, encoding: 'utf8', env: env() });
  const becomeClone = () => run('-e', "import('./scripts/clone.mjs').then((m) => m.becomeClone())");
  /** What GitHub hands out as a file, unpacked over the folder. */
  const download = () => {
    mkdirSync(folder, { recursive: true });
    execFileSync('sh', ['-c', 'git archive --format=tar MATS_Backend | tar x -C "$0"', folder], { cwd: root });
  };

  beforeEach(() => {
    git(['branch', '-m', 'MATS_Backend']);
    git(['config', 'uploadpack.allowFilter', 'true']);
    putScripts(root);
    cpSync(join(REPOSITORY, '.gitattributes'), join(root, '.gitattributes'));
    commit('scripts');
    github = `file://${root}`;
    folder = join(root, '..', 'home');
    download();
  });

  it('names its version, and becomes a clone that can be updated and can upgrade itself', async () => {
    const version = git(['rev-parse', 'HEAD']);
    expect(read('scripts/downloaded.txt', folder).trim()).toBe(version);
    // There is a newer one already when the folder is started for the first time.
    write('README.md', 'newer\n');
    commit('newer');
    becomeClone();
    expect(git(['rev-parse', 'HEAD'], folder)).toBe(version);
    expect(git(['rev-list', '--count', 'HEAD..@{upstream}'], folder)).toBe('1');
    // All files of this version are here, so that git need not ask for each of them; those of the newer one are not.
    expect(git(['rev-list', '--objects', '--missing=print', 'HEAD'], folder)).not.toMatch(/^\?/m);
    expect(git(['rev-list', '--objects', '--missing=print', '--all'], folder)).toMatch(/^\?/m);
    expect(git(['status', '--porcelain'], folder)).toBe('');
    expect(await new Workshop(folder, join(folder, 'data', 'upgrade')).obstacle()).toBeNull();
    write('src/a.ts', 'export const a = 9;\n');
    commit('news');
    expect(run('scripts/update.mjs')).toMatchObject({ status: 0, stdout: expect.stringContaining('Done') as string });
    expect(read('src/a.ts', folder)).toBe('export const a = 9;\n');
    expect(git(['rev-parse', 'HEAD'], folder)).toBe(git(['rev-parse', 'HEAD']));
  });

  it('is updated by unpacking a newer one over it, which takes the place of its own upgrades', async () => {
    becomeClone();
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', env().GIT_CONFIG_KEY_0);
    vi.stubEnv('GIT_CONFIG_VALUE_0', env().GIT_CONFIG_VALUE_0);
    expect(await upgrade(new Workshop(folder, join(folder, 'data', 'upgrade')), 'mine', 'changed\n')).not.toBeNull();
    expect(read('TEAM.md', folder)).toBe('changed\n');
    write('data/evolution/upgrades.json', JSON.stringify({ steps: [{ id: 1, kind: 'code', state: 'kept' }] }), folder);
    write('src/a.ts', 'export const a = 9;\n');
    commit('news');
    download();
    becomeClone();
    expect(git(['rev-list', '--objects', '--missing=print', git(['rev-parse', 'HEAD'])], folder)).not.toMatch(/^\?/m);
    expect(read('TEAM.md', folder)).toBe('one\ntwo\nthree\n');
    expect(git(['rev-parse', 'HEAD'], folder)).toBe(git(['rev-parse', 'HEAD']));
    expect(git(['status', '--porcelain'], folder)).toBe('');
    expect(JSON.parse(read('data/evolution/upgrades.json', folder))).toEqual({ steps: [{ id: 1, kind: 'code', state: 'back', why: 'update' }] });
  });

  it('stays as it is when GitHub cannot be reached, and leaves a clone of the owner alone', () => {
    const there = github;
    github = `${there}-nowhere`;
    becomeClone();
    expect(existsSync(join(folder, '.git'))).toBe(false);
    expect(run('scripts/update.mjs')).toMatchObject({ status: 1, stdout: expect.stringContaining('Download it again') as string });
    github = there;
    git(['init', '--quiet', '-b', 'mine'], folder);
    commit('mine', folder);
    const mine = git(['rev-parse', 'HEAD'], folder);
    becomeClone();
    expect(git(['rev-parse', 'HEAD'], folder)).toBe(mine);
  });
});
