/** Local helpers for the shared-memory surface (§6.8). */
import type { Memory, MemoryType } from '../../core/types';
import type { IconId } from '../../design/Icon';

export const PARTITIONS: MemoryType[] = ['working', 'episodic', 'semantic', 'procedural'];

export type PartitionFilter = MemoryType | 'all';
export type FreshnessBand = 'all' | 'fresh' | 'aging' | 'stale';
export type TimeWindow = 'any' | '7' | '30' | '90';

const DAY = 24 * 60 * 60 * 1000;

export function partitionKey(type: MemoryType): string {
  switch (type) {
    case 'working':
      return 'memory.working';
    case 'episodic':
      return 'memory.episodic';
    case 'semantic':
      return 'memory.semantic';
    default:
      return 'memory.procedural';
  }
}

export function partitionIcon(type: MemoryType): IconId {
  switch (type) {
    case 'working':
      return 'i-zap';
    case 'episodic':
      return 'i-history';
    case 'semantic':
      return 'i-db';
    default:
      return 'i-clipboard';
  }
}

export function privacyKey(zone: Memory['privacyZone']): string {
  switch (zone) {
    case 'personal':
      return 'memory.privacyPersonal';
    case 'work':
      return 'memory.privacyWork';
    default:
      return 'memory.privacyShared';
  }
}

export function privacyIcon(zone: Memory['privacyZone']): IconId {
  switch (zone) {
    case 'personal':
      return 'i-lock';
    case 'work':
      return 'i-users';
    default:
      return 'i-globe';
  }
}

export function trustKey(level: Memory['trustLevel']): string {
  switch (level) {
    case 'trusted':
      return 'memory.trusted';
    case 'untrusted':
      return 'memory.untrusted';
    default:
      return 'memory.unknownTrust';
  }
}

export function freshnessBand(value: number): 'fresh' | 'aging' | 'stale' {
  if (value >= 0.75) return 'fresh';
  if (value >= 0.5) return 'aging';
  return 'stale';
}

export function matchesMemory(memory: Memory, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [memory.content, memory.source, ...memory.tags].join(' ').toLowerCase().includes(needle);
}

export interface MemoryFilters {
  partition: PartitionFilter;
  tag: string | null;
  band: FreshnessBand;
  timeWindow: TimeWindow;
  query: string;
}

export function filterMemories(memories: readonly Memory[], filters: MemoryFilters): Memory[] {
  const now = Date.now();
  const windowDays = filters.timeWindow === 'any' ? 0 : Number(filters.timeWindow);
  return memories.filter((memory) => {
    if (filters.partition !== 'all' && memory.type !== filters.partition) return false;
    if (filters.tag && !memory.tags.includes(filters.tag)) return false;
    if (filters.band !== 'all' && freshnessBand(memory.freshness) !== filters.band) return false;
    if (windowDays > 0 && now - memory.updatedAt > windowDays * DAY) return false;
    return matchesMemory(memory, filters.query);
  });
}

export function tagCloud(memories: readonly Memory[]): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const memory of memories) {
    for (const tag of memory.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Review order: poison first (it needs a human), then most recently touched. */
export function sortMemories(memories: readonly Memory[]): Memory[] {
  return [...memories].sort((a, b) => {
    const poison = Number(Boolean(b.flaggedPoison)) - Number(Boolean(a.flaggedPoison));
    if (poison !== 0) return poison;
    return b.updatedAt - a.updatedAt;
  });
}

export function partitionCount(memories: readonly Memory[], partition: MemoryType): number {
  return memories.filter((memory) => memory.type === partition).length;
}
