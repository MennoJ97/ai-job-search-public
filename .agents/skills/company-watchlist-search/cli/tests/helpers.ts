import { join } from "path";

const CLI_PATH = join(import.meta.dir, "../src/cli.ts");
export const FIXTURE_WATCHLIST = join(import.meta.dir, "fixtures/watchlist.json");

export interface CLIResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Run the real CLI against the fixture watchlist (no network unless a test passes a preload). */
export async function runCLI(args: string[], env: Record<string, string> = {}): Promise<CLIResult> {
  const proc = Bun.spawn(["bun", "run", CLI_PATH, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, COMPANY_WATCHLIST: FIXTURE_WATCHLIST, ...env },
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode };
}

export function parseJSON<T = unknown>(result: CLIResult): T {
  if (result.exitCode !== 0) {
    throw new Error(`CLI exited with code ${result.exitCode}. stderr: ${result.stderr}`);
  }
  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    throw new Error(`Failed to parse JSON. stdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
}

export function parsedStderr(stderr: string): { error?: string; code?: string } {
  try {
    return JSON.parse(stderr);
  } catch {
    return {};
  }
}

type Route = (url: URL, init?: RequestInit) => Response | null;

/**
 * Replace globalThis.fetch with a router over saved responses. Any request no
 * route answers throws, so a test can never fall through to the live network.
 */
export function mockFetch(routes: Route[]): { requests: { url: URL; body?: unknown }[]; restore: () => void } {
  const original = globalThis.fetch;
  const requests: { url: URL; body?: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    for (const route of routes) {
      const res = route(url, init);
      if (res) return res;
    }
    throw new Error(`unexpected request in test: ${url}`);
  }) as typeof fetch;
  return { requests, restore: () => (globalThis.fetch = original) };
}

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
export const xml = (body: string) => new Response(body, { headers: { "Content-Type": "application/xml" } });
