/**
 * A minimal async counting semaphore: at most `max` `run` callbacks execute
 * concurrently; excess callers wait FIFO for a slot. Used to bound how many
 * memory-heavy image pipelines decode at once, so backend memory is a function
 * of the cap rather than the client's upload burst rate.
 */
export interface Semaphore {
  run<T>(fn: () => Promise<T>): Promise<T>;
  /** Like `run`, but takes every slot, so nothing else runs beside `fn`. */
  runExclusive<T>(fn: () => Promise<T>): Promise<T>;
  /** Slots currently in use — for tests and observability. */
  readonly active: number;
}

export function createSemaphore(max: number): Semaphore {
  let active = 0;
  const waiters: { slots: number; wake: () => void }[] = [];

  const acquire = async (slots: number): Promise<void> => {
    // Queue behind earlier waiters even if a slot is free: otherwise a stream
    // of small tasks could keep an exclusive one waiting forever.
    if (waiters.length === 0 && active + slots <= max) {
      active += slots;
    } else {
      await new Promise<void>((wake) => waiters.push({ slots, wake }));
    }
  };

  const release = (slots: number): void => {
    active -= slots;
    // Take the slots on behalf of each woken waiter right here, so a caller
    // arriving before it resumes cannot over-subscribe the cap.
    for (let next = waiters[0]; next && active + next.slots <= max; next = waiters[0]) {
      waiters.shift();
      active += next.slots;
      next.wake();
    }
  };

  const runWith = async <T>(slots: number, fn: () => Promise<T>): Promise<T> => {
    await acquire(slots);
    try {
      return await fn();
    } finally {
      release(slots);
    }
  };

  return {
    get active() {
      return active;
    },
    run: (fn) => runWith(1, fn),
    runExclusive: (fn) => runWith(max, fn),
  };
}
