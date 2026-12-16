import type { CandidatePhoto } from './collections.js';

const CAPTURE_GAP_MS = 2_000;
type Capture = NonNullable<CandidatePhoto['capture']>;
const byId = (a: string | null | undefined, b: string | null | undefined) => !!a && a === b;

export function nearDuplicate(a: CandidatePhoto, b: CandidatePhoto) {
  const x = a.capture, y = b.capture;
  return !!(a !== b && x && y && (byId(x.duplicateId,y.duplicateId) || byId(x.stackId,y.stackId) ||
    x.device && x.device === y.device && Math.abs((x.time ?? NaN) - (y.time ?? NaN)) <= CAPTURE_GAP_MS));
}

/** Greedy, stable representatives within a chapter; do not turn a chain of bursts into one group. */
export function distinctCaptures(photos: CandidatePhoto[]) {
  const duplicates = new Set<string>(), stacks = new Set<string>();
  // Buckets are one gap wide; at most one accepted capture per bucket for a given camera.
  const cameras = new Map<Capture['device'], Map<number, number>>();
  return photos.filter(({capture: x}) => {
    if (!x) return true;
    if (x.duplicateId && duplicates.has(x.duplicateId) || x.stackId && stacks.has(x.stackId)) return false;
    if (x.device && x.time !== undefined && Number.isFinite(x.time)) {
      const times = cameras.get(x.device) ?? new Map<number,number>();
      const bucket = Math.floor(x.time / CAPTURE_GAP_MS);
      if ([bucket-1,bucket,bucket+1].some(k => Math.abs((times.get(k) ?? NaN) - x.time!) <= CAPTURE_GAP_MS)) return false;
      times.set(bucket,x.time);
      cameras.set(x.device,times);
    }
    if (x.duplicateId) duplicates.add(x.duplicateId);
    if (x.stackId) stacks.add(x.stackId);
    return true;
  });
}
