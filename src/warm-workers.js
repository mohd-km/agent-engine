export class WarmWorkerPool {
  #entries = new Map();
  #closed = false;

  async run(key, open, runCold, task, tier, options) {
    if (this.#closed) throw new Error('Warm worker pool is closed');
    if (!open) return runCold(task, tier, options);
    let entry = this.#entries.get(key);
    if (!entry) {
      entry = { ready: Promise.resolve().then(open), tail: Promise.resolve() };
      this.#entries.set(key, entry);
    }
    const result = entry.tail.then(async () => {
      if (entry.failed) return runCold(task, tier, options);
      let worker;
      try { worker = await entry.ready; }
      catch {
        entry.failed = true;
        if (this.#entries.get(key) === entry) this.#entries.delete(key);
        return runCold(task, tier, options);
      }
      try { return await worker.run(task, tier, options); }
      catch (error) {
        entry.failed = true;
        if (this.#entries.get(key) === entry) this.#entries.delete(key);
        try { await worker.close?.(); } catch { /* The failed worker is already retired. */ }
        if (error.code !== 'WORKER_UNAVAILABLE_BEFORE_DISPATCH') {
          throw Object.assign(new Error('Warm worker outcome is uncertain: ' + error.message, { cause: error }),
            { code: 'WORKER_DISPATCH_UNCERTAIN' });
        }
        return runCold(task, tier, options);
      }
    });
    entry.tail = result.catch(() => {});
    return result;
  }

  async close() {
    this.#closed = true;
    const entries = [...this.#entries.values()];
    this.#entries.clear();
    await Promise.allSettled(entries.map(async entry => {
      await entry.tail;
      if (!entry.failed) await (await entry.ready).close?.();
    }));
  }
}
