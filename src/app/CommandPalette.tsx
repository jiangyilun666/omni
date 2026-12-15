import { useEffect, useMemo, useRef, useState } from 'react';
import { Kbd } from '../design/ui';
import { Icon, type IconId } from '../design/Icon';
import { useT } from '../core/i18n';
import { useAppState, useStore } from './store-context';

interface Entry {
  id: string;
  group: string;
  label: string;
  sub?: string;
  icon: IconId;
  run: () => void;
}

const QUICK: { route: string; labelKey: string; icon: IconId }[] = [
  { route: 'chat', labelKey: 'nav.chat', icon: 'i-chat' },
  { route: 'tasks', labelKey: 'nav.tasks', icon: 'i-task' },
  { route: 'approvals', labelKey: 'nav.approvals', icon: 'i-shield' },
  { route: 'agents', labelKey: 'nav.agents', icon: 'i-users' },
  { route: 'flows', labelKey: 'nav.flows', icon: 'i-zap' },
  { route: 'observability', labelKey: 'nav.observability', icon: 'i-activity' },
  { route: 'memory', labelKey: 'nav.memory', icon: 'i-db' },
  { route: 'skills', labelKey: 'nav.skills', icon: 'i-package' },
  { route: 'credentials', labelKey: 'nav.credentials', icon: 'i-key' },
  { route: 'settings', labelKey: 'nav.settings', icon: 'i-settings' },
  { route: 'help', labelKey: 'nav.help', icon: 'i-help' },
];

export function CommandPalette() {
  const store = useStore();
  const t = useT();
  const open = useAppState((state) => state.ui.commandOpen);
  const results = useAppState((state) => state);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActive(0);
      return;
    }
    const handle = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(handle);
  }, [open]);

  const entries = useMemo<Entry[]>(() => {
    const needle = query.trim();
    if (!needle) {
      return QUICK.map((quick) => ({
        id: quick.route,
        group: t('search.group.action'),
        label: t(quick.labelKey),
        icon: quick.icon,
        run: () => store.navigate(quick.route),
      }));
    }
    const hits = store.search(needle);
    return hits.map((hit) => {
      const groupKey: Record<string, string> = {
        session: 'search.group.session',
        agent: 'search.group.agent',
        task: 'search.group.task',
        skill: 'search.group.skill',
        memory: 'search.group.memory',
        flow: 'search.group.flow',
      };
      const iconKey: Record<string, IconId> = {
        session: 'i-chat',
        agent: 'i-users',
        task: 'i-task',
        skill: 'i-package',
        memory: 'i-db',
        flow: 'i-zap',
      };
      const [route, id] = hit.route.replace(/^\//, '').split('/');
      return {
        id: `${hit.kind}-${hit.id}`,
        group: t(groupKey[hit.kind] ?? 'search.group.action'),
        label: hit.title,
        sub: hit.subtitle,
        icon: iconKey[hit.kind] ?? 'i-search',
        run: () => store.navigate(route ?? 'chat', id ? { id } : {}),
      };
    });
  }, [query, results, store, t]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  if (!open) return null;

  const grouped = entries.reduce<Record<string, Entry[]>>((acc, entry) => {
    acc[entry.group] = [...(acc[entry.group] ?? []), entry];
    return acc;
  }, {});

  const flat = Object.values(grouped).flat();
  const activeEntry = flat[active];

  const commit = (entry?: Entry) => {
    if (!entry) return;
    entry.run();
    store.setUi({ commandOpen: false });
  };

  return (
    <div
      className="cmd-scrim"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) store.setUi({ commandOpen: false });
      }}
    >
      <div className="cmd" role="dialog" aria-modal="true" aria-label={t('search.title')}>
        <div className="cmd__input">
          <Icon name="i-search" size={17} />
          <input
            ref={inputRef}
            value={query}
            placeholder={t('search.placeholder')}
            aria-label={t('search.placeholder')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActive((current) => Math.min(flat.length - 1, current + 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActive((current) => Math.max(0, current - 1));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                commit(activeEntry);
              } else if (event.key === 'Escape') {
                store.setUi({ commandOpen: false });
              }
            }}
          />
          <Kbd>esc</Kbd>
        </div>
        <div className="cmd__list" role="listbox">
          {flat.length === 0 ? (
            <div style={{ padding: '18px 12px', color: 'var(--text-3)', fontSize: 'var(--fs-sm)' }}>
              {query.trim() ? t('search.noResults', { query: query.trim() }) : t('search.empty')}
            </div>
          ) : (
            Object.entries(grouped).map(([group, groupEntries]) => (
              <div key={group}>
                <div className="cmd__section">{group}</div>
                {groupEntries.map((entry) => {
                  const index = flat.indexOf(entry);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="option"
                      aria-selected={index === active}
                      className={`cmd__item${index === active ? ' cmd__item--active' : ''}`}
                      onMouseEnter={() => setActive(index)}
                      onClick={() => commit(entry)}
                    >
                      <span className="cmd__item__icon">
                        <Icon name={entry.icon} size={15} />
                      </span>
                      <span className="truncate">{entry.label}</span>
                      {entry.sub ? <span className="cmd__item__sub">{entry.sub}</span> : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className="cmd__foot">
          <span className="row" style={{ gap: 5 }}>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            {t('common.search')}
          </span>
          <span className="row" style={{ gap: 5 }}>
            <Kbd>↵</Kbd>
            {t('common.open')}
          </span>
          <span className="grow" />
          <span>{t('search.hint')}</span>
        </div>
      </div>
    </div>
  );
}
