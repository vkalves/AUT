import PQueue from "p-queue";

export type RateLimitQueueOptions = {
  concurrency?: number;
  intervalCap?: number;
  interval?: number;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
};

/**
 * Presets calibrados para proteger chamadas em lote à API da Meta / TikTok
 * contra rajadas (bursts) e limites de taxa em operações com dezenas de contas.
 */
export const META_API_QUEUE_OPTIONS: Pick<
  RateLimitQueueOptions,
  "concurrency" | "intervalCap" | "interval"
> = {
  concurrency: 3,
  intervalCap: 6,
  interval: 2000,
};

export const PROFILE_PHOTO_QUEUE_OPTIONS: Pick<
  RateLimitQueueOptions,
  "concurrency" | "intervalCap" | "interval"
> = {
  concurrency: 2,
  intervalCap: 4,
  interval: 1500,
};

export const MEDIA_UPLOAD_QUEUE_OPTIONS: Pick<
  RateLimitQueueOptions,
  "concurrency"
> = {
  concurrency: 3,
};

function checkAborted(signal?: AbortSignal) {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  const error = new Error("Operação cancelada.");
  error.name = "AbortError";
  throw error;
}

/**
 * Executa tarefas em lote com controle de concorrência e rate-limit usando p-queue,
 * preservando a ordem dos resultados e propagando cancelamento via AbortSignal.
 */
export async function runRateLimited<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
  options: RateLimitQueueOptions = {},
): Promise<R[]> {
  if (!items.length) return [];
  checkAborted(options.signal);

  const queue = new PQueue({
    concurrency: Math.max(1, options.concurrency ?? 3),
    ...(options.intervalCap && options.interval
      ? {
          intervalCap: Math.max(1, options.intervalCap),
          interval: Math.max(10, options.interval),
          carryoverConcurrencyCount: true,
        }
      : {}),
  });

  const results = new Array<R>(items.length);
  let completed = 0;

  let rejectAbort: ((reason?: unknown) => void) | null = null;
  const abortPromise = options.signal
    ? new Promise<never>((_resolve, reject) => {
        rejectAbort = reject;
      })
    : null;

  const onAbort = () => {
    queue.clear();
    if (rejectAbort) {
      const reason = options.signal?.reason;
      if (reason instanceof Error) {
        rejectAbort(reason);
      } else {
        const error = new Error("Operação cancelada.");
        error.name = "AbortError";
        rejectAbort(error);
      }
    }
  };
  if (options.signal) {
    options.signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    const tasks = items.map((item, index) =>
      queue.add(async () => {
        checkAborted(options.signal);
        const value = await worker(item, index);
        checkAborted(options.signal);
        results[index] = value;
        completed += 1;
        options.onProgress?.(completed, items.length);
        return value;
      }),
    );
    const allTasks = Promise.all(tasks);
    if (abortPromise) {
      // Prevent unhandled rejection if tasks reject after abort wins the race.
      allTasks.catch(() => {});
      await Promise.race([allTasks, abortPromise]);
    } else {
      await allTasks;
    }
    return results;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}
