import './messages';
import './memory.css';
import { useMemo, useState } from 'react';
import type { Memory, MemoryType } from '../../core/types';
import { useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
import { Alert, Button, Card, Chip, EmptyState, SearchInput, SectionHeader, Segmented, Select, Skeleton, useToast } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { MemoryCard } from './MemoryCard';
import { MemoryDetailModal } from './MemoryDetailModal';
import { usePageLoad } from './page-load';
import { useImportantMemories } from './useImportant';
import {
  PARTITIONS,
  filterMemories,
  partitionCount,
  partitionIcon,
  partitionKey,
  sortMemories,
  tagCloud,
  type FreshnessBand,
  type PartitionFilter,
  type TimeWindow,
} from './memory-utils';

export default function MemoryPage() {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const memories = useAppState((state) => state.memories);
  const important = useImportantMemories();

  const load = usePageLoad(() =>
    memories.every(
      (memory) =>
        typeof memory.id === 'string' &&
        typeof memory.content === 'string' &&
        Array.isArray(memory.tags) &&
        (memory.type === 'working' || memory.type === 'episodic' || memory.type === 'semantic' || memory.type === 'procedural'),
    ),
  );

  const [query, setQuery] = useState('');
  const [partition, setPartition] = useState<PartitionFilter>('all');
  const [tag, setTag] = useState<string | null>(null);
  const [band, setBand] = useState<FreshnessBand>('all');
  const [timeWindow, setTimeWindow] = useState<TimeWindow>('any');
  const [detailId, setDetailId] = useState<string | null>(null);

  const tags = useMemo(() => tagCloud(memories), [memories]);
  const visible = useMemo(
    () => sortMemories(filterMemories(memories, { partition, tag, band, timeWindow, query })),
    [memories, partition, tag, band, timeWindow, query],
  );

  const detail = detailId ? memories.find((memory) => memory.id === detailId) ?? null : null;
  const hasFilters = query.trim().length > 0 || partition !== 'all' || tag !== null || band !== 'all' || timeWindow !== 'any';

  const clearFilters = () => {
    setQuery('');
    setPartition('all');
    setTag(null);
    setBand('all');
    setTimeWindow('any');
  };

  const refresh = (memory: Memory) => {
    store.refreshMemory(memory.id);
    toast.push({ message: t('memory.refreshed'), tone: 'success' });
  };

  const header = <SectionHeader title={t('memory.title')} description={t('memory.subtitle')} level={1} />;

  if (load.phase === 'loading') {
    return (
      <div className="page">
        {header}
        <div className="mem-layout">
          <div role="status" aria-busy="true" aria-label={t('memory.loading')}>
            <div className="stack" style={{ gap: 'var(--sp-2)' }}>
              {[0, 1, 2, 3].map((index) => (
                <Skeleton key={index} height={28} style={{ borderRadius: 'var(--r-sm)' }} />
              ))}
            </div>
          </div>
          <div className="grid-cards" role="status" aria-busy="true" aria-label={t('memory.loading')}>
            {[0, 1, 2, 3].map((index) => (
              <Card key={index} padded>
                <Skeleton width="55%" height={12} />
                <div className="mt-3 stack" style={{ gap: 6 }}>
                  <Skeleton height={10} />
                  <Skeleton width="85%" height={10} />
                  <Skeleton width="70%" height={10} />
                </div>
                <div className="mt-4">
                  <Skeleton width="40%" height={8} />
                </div>
              </Card>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (load.phase === 'error') {
    return (
      <div className="page">
        {header}
        <Alert
          tone="danger"
          title={t('memory.errorTitle')}
          action={
            <Button variant="secondary" icon="i-refresh" onClick={load.retry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('memory.errorDesc')}
        </Alert>
      </div>
    );
  }

  return (
    <div className="page">
      {header}

      <div className="mem-layout">
        <aside className="mem-sidebar" aria-label={t('memory.partitions')}>
          <div className="mem-sidebar__section">
            <div className="mem-sidebar__title">{t('memory.partitions')}</div>
            <div className="mem-partition-list">
              <button
                type="button"
                className={`mem-partition${partition === 'all' ? ' mem-partition--active' : ''}`}
                aria-pressed={partition === 'all'}
                onClick={() => setPartition('all')}
              >
                <Icon name="i-grid" size={14} />
                <span className="grow truncate">{t('memory.all')}</span>
                <span className="mem-count tabular">{memories.length}</span>
              </button>
              {PARTITIONS.map((type: MemoryType) => (
                <button
                  key={type}
                  type="button"
                  className={`mem-partition${partition === type ? ' mem-partition--active' : ''}`}
                  aria-pressed={partition === type}
                  onClick={() => setPartition(type)}
                >
                  <Icon name={partitionIcon(type)} size={14} />
                  <span className="grow truncate">{t(partitionKey(type))}</span>
                  <span className="mem-count tabular">{partitionCount(memories, type)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="mem-sidebar__section">
            <div className="mem-sidebar__title">{t('memory.tags')}</div>
            <div className="mem-tagcloud">
              <Chip selected={tag === null} onClick={() => setTag(null)}>
                {t('memory.allTags')}
              </Chip>
              {tags.map((entry) => (
                <Chip key={entry.tag} selected={tag === entry.tag} onClick={() => setTag(tag === entry.tag ? null : entry.tag)}>
                  {entry.tag}
                  <span className="mem-tagcloud__count tabular">{entry.count}</span>
                </Chip>
              ))}
            </div>
          </div>

          <div className="mem-sidebar__section">
            <div className="mem-sidebar__title">{t('memory.freshness')}</div>
            <Segmented
              ariaLabel={t('memory.freshness')}
              value={band}
              onChange={setBand}
              options={[
                { value: 'all', label: t('memory.freshnessAll') },
                { value: 'fresh', label: t('memory.freshnessFresh') },
                { value: 'aging', label: t('memory.freshnessAging') },
                { value: 'stale', label: t('memory.freshnessStale') },
              ]}
            />
          </div>

          <div className="mem-sidebar__section">
            <label className="stack" style={{ gap: 4 }}>
              <span className="mem-sidebar__title">{t('memory.timeFilter')}</span>
              <Select value={timeWindow} onChange={(event) => setTimeWindow(event.target.value as TimeWindow)} aria-label={t('memory.timeFilter')}>
                <option value="any">{t('memory.timeAny')}</option>
                <option value="7">{t('memory.time7')}</option>
                <option value="30">{t('memory.time30')}</option>
                <option value="90">{t('memory.time90')}</option>
              </Select>
            </label>
          </div>

          {hasFilters ? (
            <Button variant="ghost" size="sm" icon="i-refresh" onClick={clearFilters}>
              {t('memory.clearFilters')}
            </Button>
          ) : null}
        </aside>

        <div className="mem-main">
          <div className="mem-toolbar">
            <div className="grow">
              <SearchInput
                value={query}
                onChange={setQuery}
                ariaLabel={t('memory.search')}
                placeholder={t('memory.searchPlaceholder')}
              />
            </div>
            <span className="fs-sm muted nowrap">{t('memory.count', { count: visible.length })}</span>
          </div>

          {memories.length === 0 ? (
            <EmptyState icon="i-db" title={t('memory.emptyTitle')} description={t('memory.emptyDesc')} />
          ) : visible.length === 0 ? (
            <EmptyState
              icon="i-search"
              title={t('memory.emptyFilteredTitle')}
              description={t('memory.emptyFilteredDesc')}
              action={
                <Button variant="secondary" icon="i-refresh" onClick={clearFilters}>
                  {t('memory.clearFilters')}
                </Button>
              }
            />
          ) : (
            <div className="grid-cards">
              {visible.map((memory) => (
                <MemoryCard
                  key={memory.id}
                  memory={memory}
                  important={important.isImportant(memory.id)}
                  onOpen={() => setDetailId(memory.id)}
                  onRefresh={() => refresh(memory)}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {detail ? (
        <MemoryDetailModal
          memory={detail}
          important={important.isImportant(detail.id)}
          onToggleImportant={() => important.toggleImportant(detail.id)}
          onClose={() => setDetailId(null)}
        />
      ) : null}
    </div>
  );
}
