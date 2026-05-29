/** 限制并发数的 Promise 池 */
export async function promiseAllWithConcurrency<T>(
  tasks: (() => Promise<T>)[],
  concurrency: number,
  shouldStop?: () => boolean
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let index = 0;

  const runNext = async (): Promise<void> => {
    if (shouldStop?.()) return;
    const currentIndex = index++;
    if (currentIndex >= tasks.length) return;
    try {
      results[currentIndex] = await tasks[currentIndex]();
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      throw e;
    }
    await runNext();
  };

  const workers = Array.from({ length: Math.max(1, concurrency) }, () => runNext());
  await Promise.all(workers);
  return results;
}
