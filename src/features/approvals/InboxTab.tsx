/**
 * Inbox tab — pending decisions, the batch bar, and the two-column reviewer.
 *
 * Two contract points are enforced in the UI *and* in the store, on purpose:
 *  - high-risk / irreversible items can never be part of a batch approve (§6.4),
 *    so the button is disabled with the reason visible rather than failing late;
 *  - while the e-stop is engaged every approve control is disabled and says why.
 */
import { useEffect, useState } from 'react';
import type { Approval, ApprovalSnapshot } from '../../core/types';
import type { AppState } from '../../core/store/store';
import { useSnapshot, useStore } from '../../app/store-context';
import { useT } from '../../core/i18n';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Segmented,
  Skeleton,
  useToast,
} from '../../design/ui';
import { ApprovalDetail } from './ApprovalDetail';
import { ApprovalList, type ApprovalRow } from './ApprovalList';
import { RejectModal } from './RejectModal';
import {
  INBOX_STATUSES,
  blocksBatchApprove,
  isActionable,
  sortApprovals,
  useNow,
  useSimulatedLoad,
} from './shared';

type RiskFilter = 'all' | 'medium' | 'high';

function buildRow(state: AppState, approval: Approval): ApprovalRow {
  const task = state.tasks.find((entry) => entry.id === approval.taskId);
  const step = task?.steps.find((entry) => entry.id === approval.stepId);
  const agent = state.agents.find((entry) => entry.id === approval.agentId);
  const snapshot: ApprovalSnapshot | undefined = state.snapshots.find(
    (entry) => entry.id === approval.snapshotId,
  );
  return { approval, agent, step, task, snapshot };
}

export function InboxTab() {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const state = useSnapshot();
  const now = useNow(1000);
  const loading = useSimulatedLoad();

  const [riskFilter, setRiskFilter] = useState<RiskFilter>('all');
  // Deep link: navigation (e.g. from a chat plan card or a notification) passes
  // `ui.params.id`; honour it instead of silently selecting the first pending item.
  const routeSelectedId = typeof state.ui.params.id === 'string' ? state.ui.params.id : null;
  const [selectedId, setSelectedId] = useState<string | null>(routeSelectedId);
  useEffect(() => {
    // Only react to the deep link itself — not to unrelated approval-list changes, which
    // would yank the selection back while the user is reviewing a different item.
    if (routeSelectedId && store.state.approvals.some((entry) => entry.id === routeSelectedId)) {
      setSelectedId(routeSelectedId);
    }
  }, [routeSelectedId, store]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [rejectIds, setRejectIds] = useState<string[] | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  // Building the projection is the one place that can throw on corrupt stored
  // data, so it is guarded and surfaced as the page's error state.
  // Recomputed on every render on purpose: the store mutates a single stable
  // object, so a memo keyed on `state` silently freezes the list the moment a new
  // item arrives (found by comparing the tab badge with the row count). `retryToken`
  // still forces the rebuild path through its setState.
  const projection = (() => {
    try {
      const rows = state.approvals
        .filter((approval) => INBOX_STATUSES.includes(approval.status))
        .map((approval) => buildRow(state, approval))
        .sort((left, right) => sortApprovals(left.approval, right.approval));
      return { ok: true as const, rows };
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  })();

  const rows = projection.ok ? projection.rows : [];
  const visible = rows.filter(
    (row) => riskFilter === 'all' || row.approval.riskLevel === riskFilter,
  );
  const firstVisibleId = visible[0]?.approval.id ?? null;

  // Deliberately not memoised: `state` is one stable object, so a memo keyed on it
  // would keep returning the row from the first render (see tests/architecture.test.ts).
  const selectedRow = (() => {
    const explicit = selectedId ? state.approvals.find((entry) => entry.id === selectedId) : undefined;
    const fallback = firstVisibleId
      ? state.approvals.find((entry) => entry.id === firstVisibleId)
      : undefined;
    const approval = explicit ?? fallback;
    return approval ? buildRow(state, approval) : null;
  })();

  const selectedApprovals = selectedIds.flatMap((id) => {
    const approval = state.approvals.find((entry) => entry.id === id);
    return approval && isActionable(approval) ? [approval] : [];
  });

  const batchBlocked = selectedApprovals.some(blocksBatchApprove);
  const batchApproveDisabled = selectedApprovals.length === 0 || state.eStop || batchBlocked;
  const batchNote = state.eStop
    ? t('appr.batch.frozenBlocked')
    : batchBlocked
      ? t('appr.batch.highRiskBlocked')
      : null;

  const selectableIds = visible
    .filter((row) => isActionable(row.approval))
    .map((row) => row.approval.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedIds.includes(id));
  const someSelected = !allSelected && selectableIds.some((id) => selectedIds.includes(id));

  const toggleSelected = (id: string) => {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  };

  const toggleAll = () => {
    setSelectedIds(allSelected ? [] : selectableIds);
  };

  const openApproval = (id: string) => {
    setSelectedId(id);
    const approval = state.approvals.find((entry) => entry.id === id);
    // Opening the detail *is* the machine's `open` event (pending → reviewing).
    if (approval?.status === 'pending') store.openApprovalDetail(id);
  };

  const resetSelection = () => {
    setSelectedIds([]);
    setSelectedId(null);
  };

  const handleDecided = (id: string) => {
    setSelectedIds((current) => current.filter((entry) => entry !== id));
    // An explicitly opened item keeps the panel so its decision is readable;
    // otherwise the next pending item takes over.
    if (selectedId !== id) setSelectedId(null);
  };

  const handleBatchApprove = () => {
    const ids = selectedApprovals.map((approval) => approval.id);
    if (ids.length === 0) return;
    const result = store.batchApprove(ids);
    toast.push({
      message: t('appr.toast.batchApprove', {
        ok: result.approved.length,
        blocked: result.blocked.length,
      }),
      tone: result.blocked.length > 0 ? 'warn' : 'success',
    });
    resetSelection();
  };

  const detail = (
    <ApprovalDetail row={selectedRow} now={now} onDecided={handleDecided} onBack={resetSelection} />
  );

  if (loading) {
    return (
      <div className="split" aria-busy="true">
        <div className="list">
          <span className="sr-only">{t('appr.loading')}</span>
          {[0, 1, 2].map((index) => (
            <Card key={index} padded>
              <Skeleton width="55%" height={12} />
              <div className="mt-2">
                <Skeleton width="85%" height={10} />
              </div>
              <div className="mt-2">
                <Skeleton width="40%" height={10} />
              </div>
            </Card>
          ))}
        </div>
        <Card padded>
          <Skeleton width="45%" height={16} />
          <div className="mt-3">
            <Skeleton width="100%" height={10} />
          </div>
          <div className="mt-2">
            <Skeleton width="100%" height={10} />
          </div>
          <div className="mt-2">
            <Skeleton width="70%" height={10} />
          </div>
          <div className="mt-4">
            <Skeleton width="100%" height={64} />
          </div>
        </Card>
      </div>
    );
  }

  if (!projection.ok) {
    return (
      <Card padded>
        <Alert
          tone="danger"
          title={t('appr.error.title')}
          action={
            <Button
              size="sm"
              variant="secondary"
              icon="i-refresh"
              onClick={() => setRetryToken((token) => token + 1)}
            >
              {t('common.retry')}
            </Button>
          }
        >
          {t('appr.error.body')}
          <div className="mono mt-1">{projection.message}</div>
        </Alert>
      </Card>
    );
  }

  if (rows.length === 0) {
    return selectedRow ? (
      detail
    ) : (
      <Card padded>
        <EmptyState
          icon="i-check"
          title={t('appr.empty.title')}
          description={t('appr.empty.body')}
          action={
            <Button variant="secondary" icon="i-arrow-right" onClick={() => store.navigate('tasks')}>
              {t('appr.empty.action')}
            </Button>
          }
        />
      </Card>
    );
  }

  return (
    <>
      <div className="appr-toolbar">
        <span className="appr-toolbar__count">{t('appr.pendingCount', { n: rows.length })}</span>
        <div className="grow" />
        <Segmented<RiskFilter>
          ariaLabel={t('appr.filterLabel')}
          value={riskFilter}
          onChange={setRiskFilter}
          options={[
            { value: 'all', label: t('common.all') },
            { value: 'medium', label: t('risk.medium') },
            { value: 'high', label: t('risk.high') },
          ]}
        />
      </div>

      <div className="appr-batch">
        <Checkbox
          checked={allSelected}
          indeterminate={someSelected}
          onChange={toggleAll}
          disabled={selectableIds.length === 0}
          label={t('appr.batch.selectAll')}
        />
        <span className="subtle fs-xs">{t('appr.batch.selected', { n: selectedIds.length })}</span>
        <div className="grow" />
        <Button
          variant="secondary"
          size="sm"
          icon="i-check"
          disabled={batchApproveDisabled}
          title={batchNote ?? undefined}
          onClick={handleBatchApprove}
        >
          {t('appr.batch.approve')}
        </Button>
        <Button
          variant="danger-ghost"
          size="sm"
          icon="i-x"
          disabled={selectedApprovals.length === 0 || state.eStop}
          title={state.eStop ? t('appr.batch.frozenBlocked') : undefined}
          onClick={() => setRejectIds(selectedApprovals.map((approval) => approval.id))}
        >
          {t('appr.batch.reject')}
        </Button>
        <Button
          variant="text"
          size="sm"
          disabled={selectedIds.length === 0}
          onClick={() => setSelectedIds([])}
        >
          {t('appr.batch.clear')}
        </Button>
      </div>

      {batchNote && selectedIds.length > 0 ? (
        <p className="appr-batch__note" role="status">
          {batchNote}
        </p>
      ) : null}

      <div className="split">
        <div className="appr-col">
          {visible.length === 0 ? (
            <Card padded>
              <EmptyState
                icon="i-filter"
                title={t('appr.emptyFiltered.title')}
                description={t('appr.emptyFiltered.body')}
                action={
                  <Button variant="secondary" size="sm" onClick={() => setRiskFilter('all')}>
                    {t('appr.emptyFiltered.action')}
                  </Button>
                }
              />
            </Card>
          ) : (
            <ApprovalList
              rows={visible}
              now={now}
              selectedId={selectedRow?.approval.id ?? null}
              selectedIds={selectedIds}
              onOpen={openApproval}
              onToggle={toggleSelected}
            />
          )}
        </div>
        {detail}
      </div>

      <RejectModal
        open={rejectIds !== null}
        title={t('appr.reject.batchTitle', { n: rejectIds?.length ?? 0 })}
        description={t('appr.reject.batchDesc')}
        onClose={() => setRejectIds(null)}
        onSubmit={(reason) => {
          if (!rejectIds) return false;
          const result = store.batchReject(rejectIds, reason);
          toast.push({
            message: t('appr.toast.batchReject', {
              ok: result.rejected.length,
              blocked: result.blocked.length,
            }),
            tone: result.blocked.length > 0 ? 'warn' : 'success',
          });
          setRejectIds(null);
          resetSelection();
          return true;
        }}
      />
    </>
  );
}
