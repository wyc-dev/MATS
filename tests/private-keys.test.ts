import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { envForOthers, folderForOthers, PRIVATE_SETTINGS } from '../src/config/child-env.ts';
import { CliLoginManager } from '../src/llm/cli-login.ts';
import { AntigravityCliProvider, ClaudeCodeCliProvider, CodexCliProvider, defaultCliExecRunner, type CliExecRunner } from '../src/llm/cli-providers.ts';
import { failureOf } from '../src/llm/provider-health.ts';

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
    expect(names.size).toBeGreaterThan(30);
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

});

describe('the programs are asked for an opinion and given no tools', () => {
  const question = { messages: [{ role: 'user' as const, content: 'hello' }], temperature: 0 };
  /** Stands in for the program: `says` answers what it is asked about itself, everything else is a question. */
  function stand(says: Record<string, string | Error> = {}) {
    const asked: Array<{ args: string[]; env?: Record<string, string> }> = [];
    const runner: CliExecRunner = async (_bin, args, { env }) => {
      const about = says[args.join(' ')];
      if (about instanceof Error) throw about;
      if (about === undefined) asked.push({ args, env });
      return { stdout: about ?? '{"result":"ok"}', stderr: '' };
    };
    return { runner, asked, after: (flag: string, args = asked.at(-1)!.args) => args[args.indexOf(flag) + 1] };
  }
  const CODEX = {
    'features list': 'apps        stable   true\nhooks       stable   true\nmulti_agent  deprecated  true\nshell_tool  stable   true\nview_images stable  true\n',
    'exec --help': '      --no-subagents\n          Disable subagent tools\n',
    'mcp list --json': '[{"name":"github","enabled":true},{"name":"my-files_2","enabled":true}]',
  };

  it('Codex: no commands, files, accounts, helpers, servers or hooks of its owner', async () => {
    const { runner, asked } = stand(CODEX);
    const codex = new CodexCliProvider(runner);
    await codex.chat(question);
    const args = asked[0]!.args.join(' ');
    expect(args).toContain('--sandbox read-only');
    // Only what this Codex knows: it refuses a name it has never heard.
    expect(args).toContain('--disable shell_tool --disable apps --disable multi_agent --disable hooks --no-subagents -c mcp_servers.github.enabled=false -c mcp_servers.my-files_2.enabled=false -c web_search="disabled"');
    expect(args).not.toContain('view_image');
  });

  it('Codex: is asked about itself once, and nothing at all when it does not answer that', async () => {
    let calls = 0;
    const ill = Object.assign(new Error('failed'), { stdout: '', stderr: "error: unrecognized subcommand 'features'\n\nUsage: codex [OPTIONS] [PROMPT]\n" });
    const says: Record<string, string | Error> = { ...CODEX, 'features list': ill };
    const { runner, asked } = stand(says);
    const codex = new CodexCliProvider((bin, args, options) => (args[0] === 'features' && calls++, runner(bin, args, options)));
    const failure = await codex.chat(question).catch((err: Error) => err.message);
    expect(failure).toBe('codex and MATS do not fit together. Update both.');
    expect(failureOf(String(failure))).toBe('versions');
    says['mcp list --json'] = 'No MCP servers configured yet.';
    says['features list'] = CODEX['features list'];
    await expect(codex.chat(question)).rejects.toThrow();
    expect(asked).toEqual([]);
    says['mcp list --json'] = '[]';
    await Promise.all([codex.chat(question), codex.chat(question)]);
    expect([asked.length, calls]).toEqual([2, 3]);
  });

  it('Claude Code: neither its own tools nor those of the accounts connected to it, nor the hooks of its owner', async () => {
    const { runner, asked, after } = stand();
    await new ClaudeCodeCliProvider(runner).chat(question);
    expect(after('--tools')).toBe('');
    expect(asked[0]!.args).toContain('--strict-mcp-config');
    expect(after('--disallowedTools')).toBe('mcp__*');
    // The list of forbidden tools ends where the next switch begins.
    expect(after('mcp__*')).toBe('--model');
    expect(asked[0]!.env).toEqual({ CLAUDE_CODE_SAFE_MODE: '1' });
  });

  it('Antigravity: every tool is forbidden for this question, whatever its owner allows it for other work', async () => {
    const { runner, after } = stand();
    await new AntigravityCliProvider(runner).chat(question);
    expect(JSON.parse(after('--settings')!)).toEqual({
      toolPermission: 'strict',
      permissions: { allow: [], ask: [], deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)', 'mcp(*)'] },
    });
    const old = Object.assign(new Error('failed'), { code: 2, stdout: '', stderr: 'flags provided but not defined: -settings\nUsage of agy:\n  --model   Model for the current session, if the default is not wanted\n' });
    await expect(new AntigravityCliProvider(() => Promise.reject(old)).chat(question)).rejects.toThrow('agy and MATS do not fit together. Update both.');
  });
});
