import { describe, expect, it, vi } from "vitest";
import { runRateLimited } from "./rate-limit-queue";

describe("runRateLimited (p-queue)", () => {
  it("respects concurrency limit and preserves item order", async () => {
    let active = 0;
    let peak = 0;
    const progress = vi.fn();

    const results = await runRateLimited(
      [1, 2, 3, 4, 5, 6],
      async (item) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, item % 2 === 0 ? 15 : 5));
        active -= 1;
        return item * 10;
      },
      { concurrency: 2, onProgress: progress },
    );

    expect(results).toEqual([10, 20, 30, 40, 50, 60]);
    expect(peak).toBeLessThanOrEqual(2);
    expect(progress).toHaveBeenCalledTimes(6);
    expect(progress).toHaveBeenLastCalledWith(6, 6);
  });

  it("stops queued items when AbortSignal is aborted", async () => {
    const controller = new AbortController();
    const ran: number[] = [];

    await expect(
      runRateLimited(
        [1, 2, 3, 4],
        async (item) => {
          ran.push(item);
          if (item === 1) controller.abort();
          await new Promise((resolve) => setTimeout(resolve, 10));
          return item;
        },
        { concurrency: 1, signal: controller.signal },
      ),
    ).rejects.toThrow();

    expect(ran).toEqual([1]);
  });
});
