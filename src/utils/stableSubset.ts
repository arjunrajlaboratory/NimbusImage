export function hashString(str: string): number {
  // Accumulate with djb2, then apply a finalizer mix
  // to break sequential correlation in MongoDB ObjectIDs.
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = (h << 5) + h + str.charCodeAt(i);
  }
  // murmurhash3 32-bit finalizer — avalanche mix
  h = h >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Up to `maxCount` ids chosen deterministically by lowest hash. NOT a uniform
 * random sample — the same id set always yields the same subset (the murmur
 * finalizer in hashString disperses ids well), which is the point: the chosen
 * set stays stable across pans instead of reshuffling each frame.
 *
 * Callers with precomputed hashes (e.g. AnnotationSpatialIndex) can pass
 * `hashOf` to avoid re-hashing every id on each pan/zoom; `hashOf` must return
 * the exact uint32 value of `hashString(id)` to preserve identical selection.
 */
export function selectStableSubset(
  ids: string[],
  maxCount: number,
  hashOf: (id: string, index: number) => number = hashString,
): string[] {
  if (maxCount <= 0) return [];
  if (ids.length <= maxCount) return ids;
  // Pick the `maxCount` lowest-hash ids (a deterministic, order-independent
  // pseudo-random subset). Quickselect partitions the candidates in O(N), then
  // only the retained subset is sorted. Full-sorting every candidate made the
  // 708K-annotation zoomed-out case pay O(N log N) even when it kept only 5K.
  const n = ids.length;
  const hashes = new Uint32Array(n);
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    hashes[i] = hashOf(ids[i], i);
    order[i] = i;
  }

  // The id tie-break makes the result independent of input order even in the
  // rare event of a 32-bit hash collision.
  const compareIndices = (a: number, b: number): number => {
    const hashDifference = hashes[a] - hashes[b];
    if (hashDifference !== 0) return hashDifference;
    return ids[a] < ids[b] ? -1 : ids[a] > ids[b] ? 1 : 0;
  };

  let left = 0;
  let right = n - 1;
  const target = maxCount - 1;
  while (left < right) {
    let low = left;
    let high = right;
    const pivot = order[left + ((right - left) >> 1)];
    while (low <= high) {
      while (compareIndices(order[low], pivot) < 0) low += 1;
      while (compareIndices(order[high], pivot) > 0) high -= 1;
      if (low <= high) {
        const swap = order[low];
        order[low] = order[high];
        order[high] = swap;
        low += 1;
        high -= 1;
      }
    }
    if (target <= high) {
      right = high;
    } else if (target >= low) {
      left = low;
    } else {
      break;
    }
  }

  const selected = order.slice(0, maxCount);
  selected.sort(compareIndices);
  const result: string[] = new Array(maxCount);
  for (let i = 0; i < maxCount; i++) {
    result[i] = ids[selected[i]];
  }
  return result;
}

/**
 * Return up to `count` ids with the LARGEST `sizeOf(id)`, breaking size ties by
 * ascending `hashString(id)`. The hash tie-break makes the selection a
 * deterministic, order-independent function of the id set — critical when sizes
 * are near-uniform (e.g. cell annotations), so the chosen set stays stable
 * across pans instead of reshuffling at every tie boundary.
 *
 * Each id's size and hash are computed exactly once into parallel typed arrays
 * and the top `count` are taken with a bounded min-heap (O(n log count)) — vs.
 * the old approach of allocating an object per id and full-sorting all n with a
 * key-recomputing comparator, which cost ~0.4-0.5 s per refresh at ~700K ids.
 *
 * Callers with precomputed hashes can pass `hashOf` (must match
 * `hashString(id)`) to avoid re-hashing on every refresh.
 */
export function selectLargestBySize(
  ids: string[],
  sizeOf: (id: string) => number,
  count: number,
  hashOf: (id: string, index: number) => number = hashString,
): string[] {
  if (count <= 0) return [];
  if (ids.length <= count) return ids;
  const n = ids.length;
  const sizes = new Float64Array(n);
  const hashes = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    sizes[i] = sizeOf(ids[i]);
    hashes[i] = hashOf(ids[i], i);
  }
  // Keep the `count` best in a bounded MIN-heap keyed by "evictability": the
  // root is the worst kept element, so a new candidate replaces it iff it beats
  // it. O(n log count) — ~4× faster than sorting all n at 700K — and avoids the
  // O(n log n) full sort the old object-sort paid. `worse(a, b)` ⇒ a is more
  // evictable than b: smaller size, or (size tie) larger hash/id — so the
  // smaller hash/id survives ties, matching the deterministic tie-break above.
  const worse = (a: number, b: number) => {
    if (sizes[a] !== sizes[b]) return sizes[a] < sizes[b];
    if (hashes[a] !== hashes[b]) return hashes[a] > hashes[b];
    return ids[a] > ids[b];
  };
  const heap = new Int32Array(count);
  let size = 0;
  for (let i = 0; i < n; i++) {
    if (size < count) {
      // sift up
      let c = size++;
      heap[c] = i;
      while (c > 0) {
        const p = (c - 1) >> 1;
        if (worse(heap[c], heap[p])) {
          const t = heap[c];
          heap[c] = heap[p];
          heap[p] = t;
          c = p;
        } else break;
      }
    } else if (worse(heap[0], i)) {
      // i beats the current worst — replace root and sift down
      heap[0] = i;
      let p = 0;
      for (;;) {
        const l = 2 * p + 1;
        const r = 2 * p + 2;
        let m = p;
        if (l < count && worse(heap[l], heap[m])) m = l;
        if (r < count && worse(heap[r], heap[m])) m = r;
        if (m === p) break;
        const t = heap[p];
        heap[p] = heap[m];
        heap[m] = t;
        p = m;
      }
    }
  }
  const result: string[] = new Array(size);
  for (let i = 0; i < size; i++) {
    result[i] = ids[heap[i]];
  }
  return result;
}
