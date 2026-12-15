/**
 * Observability (§6.7) — the honest window into what the agents did.
 *
 * Left: the audit events behind the current filters. Right: trace / replay /
 * ledger. Below: chain integrity, then export. Every figure states its basis;
 * the replay states that it is an event log and nothing more.
 */
import { useMemo, useState } from 'react';
import { seedLabel } from '../../core/i18n/seed';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  RiskChip,
  SectionHeader,
  Segmented,
  Select,
  Skeleton,
  Tabs,
} from '../../design/ui';
import { useI18n, useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
import type { AuditEvent } from '../../core/types';
import { computeAnchor } from '../../core/security/audit';
import { formatDuration } from '../../lib/format';
import { StepTimeline } from '../tasks/StepTimeline';
import { eventDurationMs, resultTone, taskStatusTone, useInitialLoading } from '../tasks/shared';
import { ReplayPlayer } from './ReplayPlayer';
import { LedgerView } from './LedgerView';
import { AuditIntegrityCard } from './AuditIntegrityCard';
import { ExportAuditModal } from './ExportAuditModal';
import './observability.css';
import './strings';

type RangeId = '1h' | '24h' | '7d' | '30d' | 'all';
type ResultFilter = 'all' | AuditEvent['result'];
type TabId = 'trace' | 'replay' | 'ledger';

const RANGES: RangeId[] = ['1h', '24h', '7d', '30d', 'all'];
const RANGE_MS: Record<RangeId, number> = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  all: Number.POSITIVE_INFINITY,
};
const RESULTS: Exclude<ResultFilter, 'all'>[] = ['success', 'failure', 'blocked', 'pending'];

export default function ObservabilityPage() {
  const t = useT();
  const { locale, formatDate } = useI18n();
  const store = useStore();
  const loading = useInitialLoading();

  const audit = useAppState((state) => state.audit);
  const tasks = useAppState((state) => state.tasks);
  const agents = useAppState((state) => state.agents);
  const approvals = useAppState((state) => state.approvals);
  const verdict = useAppState((state) => state.auditVerdict);

  const [range, setRange] = useState<RangeId>('7d');
  const [employee, setEmployee] = useState('all');
  const [result, setResult] = useState<ResultFilter>('all');
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('trace');
  const [exportOpen, setExportOpen] = useState(false);

  const agentName = (agentId: string): string =>
    agents.find((agent) => agent.id === agentId)?.name ?? t('common.unknown');

  const cutoff = Date.now() - RANGE_MS[range];

  const filtered = useMemo(
    () =>
      audit.filter((event) => {
        if (event.ts < cutoff) return false;
        if (employee !== 'all' && event.agent !== employee) return false;
        if (result !== 'all' && event.result !== result) return false;
        return true;
      }),
    [audit, cutoff, employee, result],
  );

  const rows = useMemo(() => [...filtered].sort((a, b) => b.seq - a.seq), [filtered]);

  const selectedEvent = useMemo(
    () =>
      filtered.find((event) => event.id === selectedEventId) ??
      rows.find((event) => Boolean(event.taskId)) ??
      null,
    [filtered, rows, selectedEventId],
  );

  const selectedTask = useMemo(
    () => (selectedEvent?.taskId ? tasks.find((task) => task.id === selectedEvent.taskId) ?? null : null),
    [tasks, selectedEvent],
  );

  const taskEvents = useMemo(
    () => (selectedTask ? audit.filter((event) => event.taskId === selectedTask.id) : []),
    [audit, selectedTask],
  );

  const succeededTasks = useMemo(
    () =>
      tasks.filter(
        (task) =>
          task.status === 'succeeded' &&
          task.updatedAt >= cutoff &&
          (employee === 'all' || task.agentId === employee),
      ),
    [tasks, cutoff, employee],
  );

  const anchor = useMemo(() => computeAnchor(audit), [audit]);

  const rangeLabel = t(`obs.range.${range}`);
  const employeeLabel = employee === 'all' ? t('obs.filter.allEmployees') : agentName(employee);
  const resultLabel = result === 'all' ? t('obs.filter.allResults') : t(`task.result.${result}`);
  const scopeLabel = t('obs.export.scope', {
    range: rangeLabel,
    employee: employeeLabel,
    result: resultLabel,
  });

  const resetFilters = () => {
    setRange('all');
    setEmployee('all');
    setResult('all');
  };

  const emptyPane = (
    <EmptyState icon="i-activity" title={t('obs.right.empty.title')} description={t('obs.right.empty.desc')} />
  );

  return (
    <div className="page page--wide">
      <SectionHeader
        level={1}
        title={t('obs.title')}
        description={t('obs.desc')}
        actions={
          <Button variant="secondary" icon="i-download" onClick={() => setExportOpen(true)}>
            {t('obs.export')}
          </Button>
        }
      />

      <Card padded className="obs-filters">
        <div className="obs-filters__row">
          <div className="obs-filters__group">
            <span className="obs-filters__label">{t('obs.filter.range')}</span>
            <Segmented<RangeId>
              options={RANGES.map((id) => ({ value: id, label: t(`obs.range.${id}`) }))}
              value={range}
              onChange={setRange}
              ariaLabel={t('obs.filter.range')}
            />
          </div>
          <div className="obs-filters__group">
            <span className="obs-filters__label">{t('obs.filter.employee')}</span>
            <Select
              value={employee}
              aria-label={t('obs.filter.employee')}
              onChange={(event) => setEmployee(event.target.value)}
            >
              <option value="all">{t('obs.filter.allEmployees')}</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="obs-filters__group">
            <span className="obs-filters__label">{t('obs.filter.result')}</span>
            <Select
              value={result}
              aria-label={t('obs.filter.result')}
              onChange={(event) => setResult(event.target.value as ResultFilter)}
            >
              <option value="all">{t('obs.filter.allResults')}</option>
              {RESULTS.map((id) => (
                <option key={id} value={id}>
                  {t(`task.result.${id}`)}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </Card>

      {!verdict.ok ? (
        <div className="mt-3">
          <Alert
            tone="danger"
            title={t('obs.integrity.errorTitle')}
            action={
              <Button size="sm" icon="i-refresh" onClick={() => store.reloadAuditVerdict()}>
                {t('obs.integrity.verify')}
              </Button>
            }
          >
            {t('obs.integrity.errorDesc', { seq: verdict.brokenAtSeq ?? '?' })}
          </Alert>
        </div>
      ) : null}

      <div className="split mt-4">
        <Card padded>
          <div className="obs-list__head">
            <h2 className="task-section__title">{t('obs.list.title')}</h2>
            <span className="fs-xs subtle tabular">{t('obs.list.count', { count: rows.length })}</span>
          </div>
          <p className="fs-xs subtle mb-3">{t('obs.list.hint')}</p>

          {loading ? (
            <div className="stack" style={{ gap: 'var(--sp-2)' }} role="status" aria-label={t('common.loading')}>
              {[0, 1, 2, 3, 4, 5].map((row) => (
                <div key={row} className="row" style={{ gap: 'var(--sp-2)' }}>
                  <Skeleton width={22} height={22} />
                  <Skeleton width={`${46 + row * 5}%`} height={11} />
                </div>
              ))}
            </div>
          ) : rows.length === 0 ? (
            <EmptyState
              icon="i-filter"
              title={t('obs.list.empty.title')}
              description={t('obs.list.empty.desc')}
              action={
                <Button variant="secondary" icon="i-refresh" onClick={resetFilters}>
                  {t('obs.list.empty.action')}
                </Button>
              }
            />
          ) : (
            <ul className="list obs-events">
              {rows.map((event) => {
                const task = event.taskId ? tasks.find((entry) => entry.id === event.taskId) : undefined;
                const elapsed = eventDurationMs(event, task);
                const active = selectedEvent?.id === event.id;
                const name = agentName(event.agent);
                return (
                  <li key={event.id}>
                    <button
                      type="button"
                      className={`list-row obs-event${active ? ' list-row--active' : ''}`}
                      aria-pressed={active}
                      onClick={() => setSelectedEventId(event.id)}
                    >
                      {/* Accessible name = the sr-only prefix + the visible row text; an
                          aria-label that only said "Select event 9" hid the row content
                          from voice control (WCAG 2.5.3 label-in-name). */}
                      <span className="sr-only">{t('obs.list.select', { seq: event.seq })}: </span>
                      <span className="obs-event__top">
                        <span className="mono subtle nowrap">#{event.seq.toString().padStart(4, '0')}</span>
                        <Avatar name={name} size={20} />
                        <span className="fs-sm fw-500 truncate">{name}</span>
                        <span className="grow" />
                        <span className="fs-xs subtle nowrap tabular">
                          {formatDate(event.ts, { dateStyle: 'short', timeStyle: 'short' })}
                        </span>
                      </span>
                      <span className="obs-event__bottom">
                        <span className="mono truncate">{event.action}</span>
                        <span className="grow" />
                        <Badge tone={resultTone(event.result)}>{t(`task.result.${event.result}`)}</Badge>
                        <span className="fs-xs subtle tabular nowrap">
                          <span className="sr-only">{t('obs.list.duration')} </span>
                          {elapsed !== undefined ? formatDuration(elapsed, locale) : '—'}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card padded>
          <Tabs
            tabs={[
              { id: 'trace', label: t('obs.tab.trace'), icon: 'i-activity' },
              { id: 'replay', label: t('obs.tab.replay'), icon: 'i-history' },
              { id: 'ledger', label: t('obs.tab.ledger'), icon: 'i-db' },
            ]}
            value={tab}
            onChange={(id) => setTab(id as TabId)}
          />
          <div className="obs-pane">
            {loading ? (
              <div className="stack" style={{ gap: 'var(--sp-3)' }}>
                <Skeleton width="46%" height={16} />
                <Skeleton width="100%" height={120} />
                <Skeleton width="100%" height={120} />
              </div>
            ) : tab === 'trace' ? (
              selectedTask ? (
                <>
                  <div className="obs-paneHead">
                    <div>
                      <h2 className="task-section__title">{t('obs.trace.title')}</h2>
                      <p className="task-section__desc">{t('obs.trace.desc', { task: seedLabel(selectedTask.title, t) })}</p>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      iconRight="i-chevron-right"
                      onClick={() => store.navigate('task', { id: selectedTask.id })}
                    >
                      {t('obs.trace.openTask')}
                    </Button>
                  </div>
                  <div className="row wrap mb-3" style={{ gap: 'var(--sp-2)' }}>
                    <Badge tone={taskStatusTone(selectedTask.status)}>{t(`status.${selectedTask.status}`)}</Badge>
                    <RiskChip level={selectedTask.riskLevel} lang={locale} />
                    <span className="fs-xs subtle tabular">
                      {t('obs.trace.steps', { count: selectedTask.steps.length })}
                    </span>
                  </div>
                  <StepTimeline
                    task={selectedTask}
                    approvals={approvals}
                    onOpenApproval={(approvalId) => store.navigate('approvals', { id: approvalId })}
                  />
                </>
              ) : (
                emptyPane
              )
            ) : tab === 'replay' ? (
              selectedTask ? <ReplayPlayer task={selectedTask} events={taskEvents} /> : emptyPane
            ) : (
              <LedgerView succeeded={succeededTasks} idPrefix="obs-ledger" />
            )}
          </div>
        </Card>
      </div>

      <AuditIntegrityCard />

      <ExportAuditModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        events={filtered}
        scopeLabel={scopeLabel}
        anchorRoot={anchor.root}
      />
    </div>
  );
}
