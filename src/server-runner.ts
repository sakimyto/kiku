import { spawn, spawnSync, type ChildProcess } from "node:child_process";

export interface ManagedServerOptions {
  readonly url: string;
  readonly command?: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
}

async function isHttpServerReachable(probeUrl: string): Promise<boolean> {
  try {
    const res = await fetch(probeUrl, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(1000),
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

function killServerTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {}
  }
}

function forceKillServerTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    killServerTree(child);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
}

export async function withManagedServer<T>(
  options: ManagedServerOptions,
  fn: () => Promise<T>
): Promise<T> {
  const command = options.command?.trim();
  if (!command) return await fn();

  let parsed: URL;
  try {
    parsed = new URL(options.url);
  } catch {
    throw new Error(`Invalid URL for --cmd server readiness check: ${options.url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`--cmd requires an http:// or https:// URL, got: ${options.url}`);
  }

  const probeUrl = parsed.href;
  if (await isHttpServerReachable(probeUrl)) {
    return await fn();
  }

  const timeoutMs = Math.max(500, options.timeoutMs ?? 30_000);
  const isWin = process.platform === "win32";
  const child = isWin
    ? spawn("cmd.exe", ["/d", "/s", "/c", command], {
        cwd: options.cwd ?? process.cwd(),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
    : spawn("/bin/sh", ["-c", command], {
        cwd: options.cwd ?? process.cwd(),
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

  let logTail = "";
  const appendLog = (chunk: Buffer | string) => {
    logTail += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if (logTail.length > 4096) logTail = logTail.slice(-4096);
  };
  child.stdout?.on("data", appendLog);
  child.stderr?.on("data", appendLog);

  let spawnErr: Error | null = null;
  child.on("error", (err) => {
    spawnErr = err;
  });

  const waitExit = async (maxWaitMs: number): Promise<void> => {
    if (child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, maxWaitMs);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  };

  const onProcessExit = () => {
    forceKillServerTree(child);
  };
  const sigHandlers = new Map<NodeJS.Signals, () => void>();
  const cleanupSignalHandlers = () => {
    process.off("exit", onProcessExit);
    for (const [sig, handler] of sigHandlers) {
      process.off(sig, handler);
    }
    sigHandlers.clear();
  };
  const trackedSignals: readonly NodeJS.Signals[] =
    process.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const sig of trackedSignals) {
    const handler = () => {
      cleanupSignalHandlers();
      killServerTree(child);
      forceKillServerTree(child);
      if (process.listenerCount(sig) === 0) {
        try {
          process.kill(process.pid, sig);
        } catch {}
      }
    };
    sigHandlers.set(sig, handler);
    process.on(sig, handler);
  }
  process.on("exit", onProcessExit);

  try {
    const deadline = performance.now() + timeoutMs;
    let ready = false;
    while (performance.now() < deadline) {
      if (spawnErr) throw spawnErr;
      if (child.exitCode !== null) {
        const details = logTail.trim() ? `\n${logTail.trim()}` : "";
        throw new Error(
          `Server command exited with code ${child.exitCode} before ${probeUrl} became reachable.${details}`
        );
      }
      if (await isHttpServerReachable(probeUrl)) {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!ready) {
      const details = logTail.trim() ? `\n${logTail.trim()}` : "";
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for ${probeUrl} from --cmd "${command}".${details}`
      );
    }
    return await fn();
  } finally {
    cleanupSignalHandlers();
    if (child.exitCode === null) {
      killServerTree(child);
      await waitExit(600);
      if (child.exitCode === null) {
        forceKillServerTree(child);
        await waitExit(200);
      }
    }
  }
}
