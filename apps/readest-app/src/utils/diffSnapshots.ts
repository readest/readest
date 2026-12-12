/** A caller can override equality, or delegate to the standard comparison. */
export type DiffInterceptor<T> = (before: T, after: T, compare: () => boolean) => boolean;

export function diffSnapshots<T, K>(
  before: readonly T[],
  after: readonly T[],
  key: (entry: T) => K,
  equal: (before: T, after: T) => boolean,
  intercept?: DiffInterceptor<T>,
) {
  const beforeByKey = new Map(before.map((entry) => [key(entry), entry]));
  const afterKeys = new Set(after.map(key));
  const added: T[] = [];
  const changed: T[] = [];
  for (const entry of after) {
    const id = key(entry);
    if (!beforeByKey.has(id)) {
      added.push(entry);
      continue;
    }
    const previous = beforeByKey.get(id)!;
    const compare = () => equal(previous, entry);
    if (!(intercept ? intercept(previous, entry, compare) : compare())) changed.push(entry);
  }
  return { added, changed, removed: before.filter((entry) => !afterKeys.has(key(entry))) };
}
