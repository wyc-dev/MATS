// ─── Provider health: what we really know about each AI connection ───
//
// One rule: never claim more than was checked.
//   - "ready" only after the provider itself said so (CLI says signed in, the
//     API accepted the key, the local server answered) or a real call worked.
//   - a check that was too slow or crashed is "unknown", never "signed out".

import type { ProviderConnectionState, ProviderStatus } from './provider.ts';

/** A healthy sign-in check takes about a second; a busy computer needs far longer. */
export const CLI_STATUS_TIMEOUT_MS = 20_000;
const KEY_CHECK_TIMEOUT_MS = 10_000;

/** How long a confirmed answer may stand in for a check that could not finish. */
export const LAST_KNOWN_GOOD_MS = 10 * 60_000;

type ProbeFailure = 'not_installed' | 'timeout' | 'signed_out' | 'versions' | 'unknown';

interface ExecFailure {
  code?: unknown;
  killed?: unknown;
  signal?: unknown;
  message?: unknown;
  stdout?: unknown;
  stderr?: unknown;
}

const SIGNED_OUT_RE = /not (?:signed|logged) in|please (?:sign|log) in|login required|"loggedIn"\s*:\s*false/i;

/** The program does not know a switch or a command that MATS gave it. */
const UNKNOWN_SWITCH_RE = /unknown (?:option|command|feature flag)|(?:unexpected|unrecognized) (?:argument|subcommand)|flags? provided but not defined/i;

/**
 * Tell apart the ways a CLI call can end badly. Only an explicit statement
 * from the CLI counts as "signed out".
 */
export function classifyCliFailure(err: unknown): ProbeFailure {
  const e = (err ?? {}) as ExecFailure;
  const message = typeof e.message === 'string' ? e.message : String(err);
  if (e.code === 'ENOENT' || /\bENOENT\b/.test(message)) return 'not_installed';
  // The CLI's own words win over how the process ended.
  const said = `${String(e.stdout ?? '')}\n${String(e.stderr ?? '')}`;
  if (SIGNED_OUT_RE.test(said) || SIGNED_OUT_RE.test(message)) return 'signed_out';
  if (UNKNOWN_SWITCH_RE.test(said)) return 'versions';
  if (e.killed === true || e.signal === 'SIGTERM' || e.signal === 'SIGKILL' || e.code === 'ETIMEDOUT' || /timed? ?out/i.test(message)) {
    return 'timeout';
  }
  return 'unknown';
}

/** True when a failed model call was refused because of the sign-in or the key. */
export function isAuthFailure(message: string): boolean {
  return (
    SIGNED_OUT_RE.test(message) ||
    /\b(?:error|status|http)\s*:?\s*40[13]\b/i.test(message) ||
    /invalid[ _-]?(?:x-)?api[ _-]?key|api key not valid|authentication_error|unauthori[sz]ed|(?:token|session|credentials?) (?:has |have )?expired/i.test(message)
  );
}

/** Why an AI gave no usable answer. The dashboard says it in the user's language. */
export type AiFailure = 'signed_out' | 'versions' | 'quota' | 'timeout' | 'offline' | 'too_long' | 'model' | 'unreadable' | 'other';

const FAILURES: ReadonlyArray<[AiFailure, RegExp]> = [
  ['versions', /do not fit together/],
  ['quota', /quota|usage limit|rate[ _-]?limit|limit reached|hit your [\w -]*limit|too many requests|\b429\b|resource[ _]exhausted|credit balance/i],
  ['timeout', /timed? ?out/i],
  ['offline', /connection|econnrefused|econnreset|enotfound|fetch failed|could not resolve/i],
  ['too_long', /context length|token limit|too long/i],
  ['model', /model.*(?:not found|not available|not supported|does not exist)/i],
  ['unreadable', /json|parse|syntax|empty (?:answer|response)/i],
];

export function failureOf(message: string): AiFailure {
  if (isAuthFailure(message)) return 'signed_out';
  return FAILURES.find(([, pattern]) => pattern.test(message))?.[0] ?? 'other';
}

export interface KeyCheckResult {
  state: Extract<ProviderConnectionState, 'ready' | 'key_rejected' | 'unknown'>;
  detail: string;
  body?: unknown;
}

/**
 * Ask the provider's model list with this key. The list costs nothing and is
 * refused when the key is wrong, so it is a true check of the key.
 */
export async function checkKeyByListingModels(
  url: string,
  headers: Record<string, string>,
  provider: string,
  timeoutMs = KEY_CHECK_TIMEOUT_MS,
): Promise<KeyCheckResult> {
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const slow = err instanceof Error && /timeout|abort/i.test(`${err.name} ${err.message}`);
    return {
      state: 'unknown',
      detail: slow ? `${provider} did not answer in time` : `Could not reach ${provider}`,
    };
  }
  const text = await res.text().catch(() => '');
  if (res.ok) {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return { state: 'unknown', detail: `${provider} sent an answer that is not a model list` };
    }
    return { state: 'ready', detail: `${provider} accepted the key`, body };
  }
  // Google answers a wrong key with 400 "API key not valid"; the others with 401 or 403.
  if (res.status === 401 || res.status === 403 || (res.status === 400 && /api[ _]key/i.test(text))) {
    return { state: 'key_rejected', detail: `${provider} refused this key (HTTP ${res.status})` };
  }
  return { state: 'unknown', detail: `${provider} answered HTTP ${res.status}` };
}

/**
 * Remembers the last answer per provider so that one slow check does not turn
 * into a false alarm, and so that several open pages share one check.
 */
export class ProviderHealthBook {
  private readonly last = new Map<string, ProviderStatus>();
  private readonly inFlight = new Map<string, Promise<ProviderStatus>>();
  private readonly lastSuccess = new Map<string, number>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  peek(id: string): ProviderStatus | undefined {
    return this.last.get(id);
  }

  /** A real answer from the model proves the connection better than any check. */
  noteSuccess(id: string): void {
    this.lastSuccess.set(id, this.now());
  }

  /** Forget what we knew: the key, the account or the server address changed. */
  forget(id: string): void {
    this.last.delete(id);
    this.lastSuccess.delete(id);
    this.inFlight.delete(id);
  }

  /** Forget only the cached answer, so that the next look asks again. */
  expire(id: string): void {
    this.last.delete(id);
    this.lastSuccess.delete(id);
  }

  check(id: string, probe: () => Promise<ProviderStatus>): Promise<ProviderStatus> {
    const running = this.inFlight.get(id);
    if (running) return running;
    const started: Promise<ProviderStatus> = probe()
      .then((fresh) => {
        // A check that was overtaken by forget() must not bring the old answer back.
        if (this.inFlight.get(id) !== started) return fresh;
        const settled = this.reconcile(id, fresh);
        this.last.set(id, settled);
        return settled;
      })
      .finally(() => {
        if (this.inFlight.get(id) === started) this.inFlight.delete(id);
      });
    this.inFlight.set(id, started);
    return started;
  }

  private reconcile(id: string, fresh: ProviderStatus): ProviderStatus {
    const now = this.now();
    if (fresh.state !== 'unknown') return { ...fresh, checkedAt: now };

    const previous = this.last.get(id);
    const provenAt = Math.max(
      previous?.state === 'ready' ? previous.checkedAt ?? 0 : 0,
      this.lastSuccess.get(id) ?? 0,
    );
    if (provenAt > 0 && now - provenAt <= LAST_KNOWN_GOOD_MS) {
      return {
        ...fresh,
        state: 'ready',
        connected: true,
        configured: true,
        accountLabel: fresh.accountLabel ?? previous?.accountLabel ?? null,
        detail: previous?.state === 'ready' ? previous.detail : 'The last call to this AI worked',
        checkedAt: provenAt,
        checkNote: fresh.detail,
      };
    }
    return { ...fresh, checkedAt: now };
  }
}
