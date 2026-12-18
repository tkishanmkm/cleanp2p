import { createServer, type Server as HttpServer } from 'node:http';

export interface WorkerRuntimeState {
  isDatabaseConnected: boolean;
  activeEVMListeners: string[];
  depositWorkerRunning: boolean;
  confirmationsWorkerRunning: boolean;
  withdrawalWorkerRunning: boolean;
  startedAt: string;
  shuttingDown: boolean;
  inFlightScheduledJobs: string[];
}

export interface ScheduledJobRuntime {
  inFlightJobs: Set<string>;
  activePromises: Set<Promise<void>>;
  isShuttingDown: () => boolean;
  onInFlightChange?: (jobs: string[]) => void;
}

export function createScheduledJobRunner(
  name: string,
  action: () => Promise<void> | void,
  runtime: ScheduledJobRuntime,
): () => Promise<boolean> {
  return () => {
    if (runtime.isShuttingDown()) {
      console.info(`[Cron: ${name}] Skipping tick while worker shutdown is in progress.`);
      return Promise.resolve(false);
    }
    if (runtime.inFlightJobs.has(name)) {
      console.warn(`[Cron: ${name}] Skipping overlapping tick (previous run still in progress).`);
      return Promise.resolve(false);
    }

    runtime.inFlightJobs.add(name);
    runtime.onInFlightChange?.(Array.from(runtime.inFlightJobs));

    const runPromise = (async () => {
      try {
        await action();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[Cron: ${name}] Job failed:`, message);
      } finally {
        runtime.inFlightJobs.delete(name);
        runtime.onInFlightChange?.(Array.from(runtime.inFlightJobs));
      }
    })();

    runtime.activePromises.add(runPromise);
    void runPromise.finally(() => {
      runtime.activePromises.delete(runPromise);
    });

    return runPromise.then(() => true);
  };
}

export function createWorkerHealthServer(getSnapshot: () => WorkerRuntimeState): HttpServer {
  return createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const pathname = (req.url || '/').split('?')[0];
    const snapshot = getSnapshot();
    const memory = process.memoryUsage();
    const payload = {
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      dbConnected: snapshot.isDatabaseConnected,
      shuttingDown: snapshot.shuttingDown,
      depositIngestion: snapshot.depositWorkerRunning,
      depositConfirmations: snapshot.confirmationsWorkerRunning,
      withdrawals: snapshot.withdrawalWorkerRunning,
      inFlightScheduledJobs: snapshot.inFlightScheduledJobs,
      rssMemoryMb: Math.round(memory.rss / (1024 * 1024)),
      heapUsedMb: Math.round(memory.heapUsed / (1024 * 1024)),
    };

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');

    if (method === 'GET' && pathname === '/healthz') {
      res.statusCode = snapshot.shuttingDown ? 503 : 200;
      res.end(JSON.stringify({ status: snapshot.shuttingDown ? 'shutting_down' : 'ok', ...payload }));
      return;
    }

    if (method === 'GET' && pathname === '/readyz') {
      const ready = snapshot.isDatabaseConnected && !snapshot.shuttingDown;
      res.statusCode = ready ? 200 : 503;
      res.end(JSON.stringify({ status: ready ? 'ready' : 'not_ready', ...payload }));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not Found' }));
  });
}

export async function drainWorkerForShutdown(options: {
  activePromises: Set<Promise<void>>;
  stopLoops: () => void;
  closeServer?: () => Promise<void>;
  timeoutMs?: number;
}): Promise<{ drained: boolean }> {
  const timeoutMs = Math.max(50, options.timeoutMs ?? 10_000);
  options.stopLoops();

  let drained = true;
  if (options.activePromises.size > 0) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const drainOutcome = await Promise.race([
        Promise.allSettled(Array.from(options.activePromises)).then(() => 'drained' as const),
        new Promise<'timed_out'>((resolve) => {
          timer = setTimeout(() => resolve('timed_out'), timeoutMs);
          if (typeof timer.unref === 'function') timer.unref();
        }),
      ]);
      drained = drainOutcome === 'drained';
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (options.closeServer) {
    await options.closeServer();
  }

  return { drained };
}
