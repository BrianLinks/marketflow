import { describe, expect, it } from "vitest";
import { IdempotencyRegistry, KeyedMutex } from "../src/index.js";

const tick = () => new Promise<void>((r) => setTimeout(r, 1));

describe("KeyedMutex", () => {
  it("never overlaps work on the same key and keeps submission order", async () => {
    const mutex = new KeyedMutex();
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        mutex.run("k", async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await tick();
          order.push(i);
          active--;
        }),
      ),
    );
    expect(maxActive).toBe(1);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("lets different keys run at the same time", async () => {
    const mutex = new KeyedMutex();
    let active = 0;
    let maxActive = 0;
    await Promise.all(
      ["a", "b", "c"].map((k) =>
        mutex.run(k, async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await tick();
          active--;
        }),
      ),
    );
    expect(maxActive).toBe(3);
  });

  it("keeps going after a task fails", async () => {
    const mutex = new KeyedMutex();
    const failed = mutex.run("k", async () => {
      throw new Error("boom");
    });
    await expect(failed).rejects.toThrow("boom");
    await expect(mutex.run("k", async () => 42)).resolves.toBe(42);
  });
});

describe("IdempotencyRegistry", () => {
  const make = () => new IdempotencyRegistry<number>((k) => new Error(`conflict ${k}`));

  it("runs once for repeated and simultaneous calls with the same key", async () => {
    const reg = make();
    let calls = 0;
    const start = async () => {
      calls++;
      await tick();
      return 7;
    };
    const results = await Promise.all(Array.from({ length: 20 }, () => reg.once("k", "f", start)));
    expect(results.every((r) => r === 7)).toBe(true);
    expect(await reg.once("k", "f", start)).toBe(7);
    expect(calls).toBe(1);
  });

  it("rejects the same key with a different fingerprint", async () => {
    const reg = make();
    await reg.once("k", "f1", async () => 1);
    await expect(reg.once("k", "f2", async () => 2)).rejects.toThrow("conflict k");
  });

  it("forgets failures so the key can be retried", async () => {
    const reg = make();
    let attempt = 0;
    const start = async () => {
      attempt++;
      if (attempt === 1) throw new Error("first try fails");
      return attempt;
    };
    await expect(reg.once("k", "f", start)).rejects.toThrow("first try");
    await expect(reg.once("k", "f", start)).resolves.toBe(2);
  });
});
