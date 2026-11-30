// 生活圈的種子工具（純函式、零依賴）。
//
// 刻意不與 moments_schedule.ts、life_schedule.ts 共用 fnv1a：抽共用 helper 會動到
// 已上線的每日排程。生活圈的每個決策都用自己的子種子，同一天重算得到同一份結果，
// 生成失敗可以安全重試（規格 6.1）。

export function circleHash(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** [0, 1) 的穩定亂數。 */
export function rollUnit(seed: string): number {
  return circleHash(seed) / 0x100000000;
}

/** [min, max] 的整數，兩端都含。 */
export function intBetween(seed: string, min: number, max: number): number {
  if (max < min) throw new RangeError(`intBetween: max ${max} < min ${min}`);
  return min + (circleHash(seed) % (max - min + 1));
}

export function pickFrom<T>(items: readonly T[], seed: string): T {
  if (items.length === 0) throw new RangeError("pickFrom: empty list");
  return items[circleHash(seed) % items.length];
}

/** 依權重抽一個；權重都不大於 0 時回 null。 */
export function pickWeighted<T>(
  items: readonly T[],
  weightOf: (item: T) => number,
  seed: string,
): T | null {
  let total = 0;
  for (const item of items) total += Math.max(0, weightOf(item));
  if (total <= 0) return null;
  let target = rollUnit(seed) * total;
  for (const item of items) {
    const weight = Math.max(0, weightOf(item));
    if (weight <= 0) continue;
    if (target < weight) return item;
    target -= weight;
  }
  // 浮點誤差落到最後：回最後一個正權重的項目。
  for (let index = items.length - 1; index >= 0; index--) {
    if (weightOf(items[index]) > 0) return items[index];
  }
  return null;
}

/** 穩定洗牌（Fisher–Yates，每一步用不同子種子）。不改原陣列。 */
export function shuffleSeeded<T>(items: readonly T[], seed: string): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const swap = circleHash(`${seed}|${index}`) % (index + 1);
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}
