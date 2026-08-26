// Pure functions: title filter, location filter, dedup + repost detection.
// All run in-dashboard on already-fetched Job[]; no network, no tokens.

import type { Job, LocationFilter, TitleFilter } from "./types.js";

const lc = (s: string) => s.toLowerCase();

/** At least one positive matches AND no negative matches (case-insensitive). */
export function passesTitle(title: string, f: TitleFilter): boolean {
  const t = lc(title);
  if (f.negative?.some((n) => t.includes(lc(n)))) return false;
  if (!f.positive?.length) return true;
  return f.positive.some((p) => t.includes(lc(p)));
}

/**
 * Location semantics (in order): empty → pass; always_allow hit → pass;
 * block hit → reject; allow empty → pass; allow non-empty → must match one.
 */
export function passesLocation(location: string, f?: LocationFilter): boolean {
  if (!f) return true;
  const loc = lc(location);
  if (!loc) return true;
  if (f.always_allow?.some((k) => loc.includes(lc(k)))) return true;
  if (f.block?.some((k) => loc.includes(lc(k)))) return false;
  if (!f.allow?.length) return true;
  return f.allow.some((k) => loc.includes(lc(k)));
}

export interface DedupResult {
  fresh: Job[]; // genuinely new since last scan
  reposts: Job[]; // previously encountered — STILL SHOWN (a re-posting carries repost:true)
}

/**
 * Split jobs into fresh vs previously-seen. IMPORTANT: previously-seen jobs are
 * NOT dropped — they are returned in `reposts` so the inbox always shows the full
 * current relevant set (the select-and-fill workflow needs to see every matching
 * job, not only ones that appeared since the last scan). History is only used to
 * BADGE what is new, never to hide. Within a single scan we still de-duplicate by
 * id. `historyTitles` maps `${company}|${title}` → seen-before, so a role
 * re-posted under a fresh id is flagged repost:true; a job whose exact id was seen
 * before is shown plainly.
 */
export function dedup(jobs: Job[], seenIds: Set<string>, historyTitles: Set<string>): DedupResult {
  const fresh: Job[] = [];
  const reposts: Job[] = [];
  const localSeen = new Set<string>();
  for (const j of jobs) {
    if (localSeen.has(j.id)) continue; // within-scan de-dup only
    localSeen.add(j.id);
    const key = `${lc(j.company)}|${lc(j.title)}`;
    const idSeen = seenIds.has(j.id);
    const titleSeen = historyTitles.has(key);
    if (!idSeen && !titleSeen) {
      fresh.push(j); // brand new
    } else if (!idSeen && titleSeen) {
      reposts.push({ ...j, repost: true }); // same role re-posted under a new id → badge
    } else {
      reposts.push(j); // this exact posting was seen before → show plainly, no badge
    }
  }
  return { fresh, reposts };
}
