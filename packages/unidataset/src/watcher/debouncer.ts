export class KeyedDebouncer {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private pending = new Map<string, { resolve: (val: unknown) => void; reject: (err: unknown) => void }[]>();

  public debounce<T>(key: string, fn: () => Promise<T> | T, delayMs = 150): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let list = this.pending.get(key);
      if (!list) {
        list = [];
        this.pending.set(key, list);
      }
      list.push({ resolve: resolve as (val: unknown) => void, reject });

      const existingTimer = this.timers.get(key);
      if (existingTimer) {
        clearTimeout(existingTimer);
      }

      const timer = setTimeout(async () => {
        this.timers.delete(key);
        const waiting = this.pending.get(key) || [];
        this.pending.delete(key);

        try {
          const result = await fn();
          for (const item of waiting) {
            item.resolve(result);
          }
        } catch (err) {
          for (const item of waiting) {
            item.reject(err);
          }
        }
      }, delayMs);

      this.timers.set(key, timer);
    });
  }

  public cancel(key: string): void {
    const timer = this.timers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(key);
    }
    const waiting = this.pending.get(key) || [];
    this.pending.delete(key);
    for (const item of waiting) {
      item.reject(new Error(`Debounce cancelled for key: ${key}`));
    }
  }

  public clear(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    for (const waiting of this.pending.values()) {
      for (const item of waiting) {
        item.reject(new Error('Debouncer cleared'));
      }
    }
    this.pending.clear();
  }
}
