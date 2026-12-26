import { describe, it, expect, vi } from 'vitest';
import {
  getBrowserOpenCommand,
  openBrowserUrl,
  shouldAutoOpenBrowser,
} from '../src/utils/open-browser.ts';

describe('Browser auto-open helper', () => {
  it('respects test/CI/headless opt-outs and enables on explicit flag or interactive TTY', () => {
    expect(shouldAutoOpenBrowser({ NODE_ENV: 'test' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ VITEST: 'true' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ CI: '1' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ MATS_NO_OPEN: '1' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ MATS_OPEN_BROWSER: 'false' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ MATS_AUTO_OPEN_BROWSER: '0' }, true)).toBe(false);
    expect(shouldAutoOpenBrowser({ MATS_AUTO_OPEN_BROWSER: '1' }, false)).toBe(true);
    expect(shouldAutoOpenBrowser({}, true)).toBe(true);
    expect(shouldAutoOpenBrowser({}, false)).toBe(false);
  });

  it('builds shell-free platform commands and rejects unsafe/non-http URLs', () => {
    expect(getBrowserOpenCommand('http://127.0.0.1:3456', 'darwin')).toEqual({
      file: 'open',
      args: ['http://127.0.0.1:3456'],
    });
    expect(getBrowserOpenCommand('http://127.0.0.1:3456', 'linux')).toEqual({
      file: 'xdg-open',
      args: ['http://127.0.0.1:3456'],
    });
    expect(getBrowserOpenCommand('http://127.0.0.1:3456', 'win32')).toEqual({
      file: 'cmd',
      args: ['/c', 'start', '', 'http://127.0.0.1:3456'],
    });
    expect(getBrowserOpenCommand('file:///etc/passwd', 'darwin')).toBeNull();
    expect(getBrowserOpenCommand('javascript:alert(1)', 'darwin')).toBeNull();
    expect(getBrowserOpenCommand('http://127.0.0.1:3456 ; rm -rf /', 'darwin')).toBeNull();

    const unref = vi.fn();
    const runner = vi.fn(() => ({ unref })) as unknown as typeof import('node:child_process').execFile;
    vi.stubEnv('HYPERLIQUID_PRIVATE_KEY', 'this-stays-here');
    expect(openBrowserUrl('http://127.0.0.1:3456', 'darwin', runner)).toBe(true);
    vi.unstubAllEnvs();
    // Nor does the browser get to see a key.
    expect(runner).toHaveBeenCalledWith('open', ['http://127.0.0.1:3456'], { windowsHide: true, env: expect.not.objectContaining({ HYPERLIQUID_PRIVATE_KEY: expect.anything() as string }) as object }, expect.any(Function));
    expect(unref).toHaveBeenCalledTimes(1);
    expect(openBrowserUrl('javascript:alert(1)', 'darwin', runner)).toBe(false);
  });
});
