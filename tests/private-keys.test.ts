import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { envForOthers, folderForOthers, PRIVATE_SETTINGS } from '../src/config/child-env.ts';
import { withKeyOfItsAddress } from '../src/config/env-file.ts';
import { CliLoginManager } from '../src/llm/cli-login.ts';
import { ClaudeCodeCliProvider, CodexCliProvider, defaultCliExecRunner } from '../src/llm/cli-providers.ts';

const SECRET = 'this-stays-here';

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(at) : entry.name.endsWith('.ts') ? [at] : [];
  });
}

describe("the user's keys stay with MATS", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mats-keys-')));
    for (const name of PRIVATE_SETTINGS) vi.stubEnv(name, SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A program that writes down what it can see. */
  const program = (name: string, end = 0) => {
    const seen = path.join(dir, 'seen');
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n{ env; echo "FOLDER=$(pwd -P)"; echo "FILES=$(ls -A)"; } > '${seen}'\ncat '${seen}'\nexit ${end}\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${dir}:/usr/bin:/bin`);
    return () => fs.readFileSync(seen, 'utf-8');
  };
  const check = (seen: string) => {
    expect(seen).toContain(`PATH=${dir}`);
    expect(seen).not.toContain(SECRET);
    expect(seen).toMatch(/^FILES=$/m);
    expect(seen).toContain(`FOLDER=${fs.realpathSync(folderForOthers())}\n`);
    expect(process.cwd().startsWith(folderForOthers())).toBe(false);
  };

  it('every key, token and account in the source code is on the list', () => {
    const names = new Set<string>();
    for (const file of sourceFiles(path.resolve('src'))) {
      const text = fs.readFileSync(file, 'utf-8');
      for (const [, name] of text.matchAll(/env(?:\.|\[['"])([A-Z][A-Z0-9_]+)/g)) names.add(name!);
      for (const [, name] of text.matchAll(/^\s+([A-Z][A-Z0-9_]+): z\./gm)) names.add(name!);
    }
    expect(names.size).toBeGreaterThan(100);
    const secret = [...names].filter((name) => /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PRIVATE|WALLET|BOT|CHAT_ID|USER_ID)(?:_|$)/.test(name));
    expect(secret).toContain('HYPERLIQUID_PRIVATE_KEY');
    expect(secret.filter((name) => !PRIVATE_SETTINGS.includes(name))).toEqual([]);
  });

  it('an AI program that is asked something sees none of them, and starts in an empty folder', async () => {
    program('codex');
    check((await defaultCliExecRunner('codex', [], { timeout: 10_000 })).stdout);
    expect(envForOthers()['PATH']).toBe(process.env['PATH']);
  });

  it('nor does a sign-in', async () => {
    const seen = program('claude', 1);
    const manager = new CliLoginManager(async () => Promise.reject(new Error('not asked')), { isMissing: () => false });
    manager.start('claude-code');
    await vi.waitFor(() => expect(manager.get('claude-code')).toMatchObject({ phase: 'failed' }), 5_000);
    check(seen());
  });

  it('a folder that others can write to is not used', () => {
    const own = folderForOthers(dir);
    expect(folderForOthers(dir)).toBe(own);
    expect(fs.statSync(own).mode & 0o777).toBe(0o700);
    fs.chmodSync(own, 0o777);
    const other = folderForOthers(dir);
    expect(other).not.toBe(own);
    expect(fs.statSync(other).mode & 0o777).toBe(0o700);
  });

  it('the programs are asked for an opinion and given no tools', async () => {
    const asked: string[][] = [];
    const runner = async (_bin: string, args: string[]) => {
      asked.push(args);
      return { stdout: '{"result":"ok"}', stderr: '' };
    };
    const messages = [{ role: 'user' as const, content: 'hello' }];
    await new CodexCliProvider(runner).chat({ messages });
    await new ClaudeCodeCliProvider(runner).chat({ messages });
    expect(asked[0]!.join(' ')).toContain('--sandbox read-only');
    expect(asked[0]!.join(' ')).toContain('-c features.shell_tool=false -c web_search="disabled"');
    expect(asked[1]!.slice(asked[1]!.indexOf('--tools'), asked[1]!.indexOf('--tools') + 3)).toEqual(['--tools', '', '--strict-mcp-config']);
  });

  it('a Supabase key goes when the address changes to another project', () => {
    vi.stubEnv('SUPABASE_URL', 'https://mine.supabase.co');
    const next = (values: Record<string, string>) => withKeyOfItsAddress(values);
    expect(next({ SUPABASE_URL: 'https://other.example' })).toEqual({ SUPABASE_URL: 'https://other.example', SUPABASE_SERVICE_ROLE_KEY: '' });
    expect(next({ SUPABASE_URL: '' })).toMatchObject({ SUPABASE_SERVICE_ROLE_KEY: '' });
    expect(next({ SUPABASE_URL: 'https://mine.supabase.co/' })).toEqual({ SUPABASE_URL: 'https://mine.supabase.co/' });
    expect(next({ SUPABASE_URL: 'https://other.example', SUPABASE_SERVICE_ROLE_KEY: 'its own' })).toMatchObject({ SUPABASE_SERVICE_ROLE_KEY: 'its own' });
    expect(next({ TELEGRAM_CHAT_ID: '1' })).toEqual({ TELEGRAM_CHAT_ID: '1' });
    vi.stubEnv('SUPABASE_URL', '');
    expect(next({ SUPABASE_URL: 'https://mine.supabase.co' })).toEqual({ SUPABASE_URL: 'https://mine.supabase.co' });
  });
});
