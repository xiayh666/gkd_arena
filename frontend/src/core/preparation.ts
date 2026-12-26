/** One computation or condition, independent of the UI and transport. */
export interface Resource<T> {
  readonly dependencies: readonly Resource<unknown>[];
  run: (signal: AbortSignal, ...values: unknown[]) => T | Promise<T>;
}

export function resource<T>(run: (signal: AbortSignal) => T | Promise<T>): Resource<T> {
  return {dependencies: [], run};
}

type Inputs<Steps extends readonly Resource<unknown>[]> = {
  -readonly [K in keyof Steps]: Steps[K] extends Resource<infer Value> ? Value : never;
};

export function after<const Steps extends readonly Resource<unknown>[], Output>(
  dependencies: Steps,
  run: (signal: AbortSignal, ...inputs: Inputs<Steps>) => Output | Promise<Output>,
): Resource<Output> {
  return {dependencies, run: (signal, ...inputs) => run(signal, ...inputs as Inputs<Steps>)};
}

/** Adapt a switch or an existing task to a one-shot condition without polling. */
export function when(check: () => boolean, subscribe: (changed: () => void) => () => void) {
  return resource(async signal => {
    if (check()) return;
    let unsubscribe: (() => void) | undefined;
    let abort: (() => void) | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, {once:true});
        const changed = () => {
          try { if (check()) resolve(); } catch (error) { reject(error); }
        };
        unsubscribe = subscribe(changed);
        changed();
      });
    } finally {
      unsubscribe?.();
      if (abort) signal.removeEventListener('abort', abort);
    }
  });
}

/** Only reachable dependencies run. Share each result within this attempt. */
export async function prepare<T>(target: Resource<T>, parent: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, parent]);
  const cache = new Map<Resource<unknown>, Promise<unknown>>();
  const visiting = new Set<Resource<unknown>>();

  function read<R>(node: Resource<R>): Promise<R> {
    if (visiting.has(node)) return Promise.reject(Error('准备任务存在循环依赖'));
    const hit = cache.get(node);
    if (hit) return hit as Promise<R>;
    visiting.add(node);
    const inputs = node.dependencies.map(read);
    visiting.delete(node);
    const result = Promise.all(inputs).then(values => {
      signal.throwIfAborted();
      return node.run(signal, ...values);
    });
    cache.set(node, result);
    return result;
  }

  parent.throwIfAborted();
  // A dynamic import, for example, cannot be interrupted. Stop waiting for it
  // immediately and skip any downstream work after cancellation.
  let stop!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(parent.reason);
    parent.addEventListener('abort', stop, {once:true});
  });
  try {
    const result = await Promise.race([read(target), cancelled]);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    parent.removeEventListener('abort', stop);
  }
}
