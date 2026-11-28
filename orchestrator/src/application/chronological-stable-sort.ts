export function chronologicalStableSort<T>(items: readonly T[], timestampOf: (item: T) => Date): T[] {
  return items
    .map((item, index) => ({ item, index, timestamp: timestampOf(item).getTime() }))
    .sort((left, right) => left.timestamp - right.timestamp || left.index - right.index)
    .map(({ item }) => item);
}
