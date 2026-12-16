import './messages';
import './flows.css';
import { useEffect, useMemo, useState } from 'react';
import type { Flow } from '../../core/types';
import { useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
import { Alert, Button, Card, EmptyState, Modal, SectionHeader, Skeleton, useToast } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { permissionSnapshotDrift } from '../../core/engine/flows';
import { suggestAutomations } from '../../core/engine/flow-suggestions';
import { FlowRow, type FlowAction } from './FlowRow';
import { FlowDetail } from './FlowDetail';
import { FlowWizard } from './FlowWizard';
import { ResumeFlowModal } from './ResumeFlowModal';
import { usePageLoad } from './page-load';
import { currentPermissions, intentLabel } from './flow-utils';

export default function FlowsPage() {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const flows = useAppState((state) => state.flows);
  const tasks = useAppState((state) => state.tasks);
  const agents = useAppState((state) => state.agents);
  const credentials = useAppState((state) => state.credentials);

  const load = usePageLoad(() =>
    flows.every(
      (flow) =>
        typeof flow.id === 'string' &&
        typeof flow.name === 'string' &&
        Array.isArray(flow.actions) &&
        Array.isArray(flow.runs) &&
        (flow.trigger.kind === 'schedule' || flow.trigger.kind === 'condition'),
    ),
  );

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [resumeId, setResumeId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const snapshot = useMemo(() => currentPermissions(credentials, agents), [credentials, agents]);
  const suggestions = useMemo(() => suggestAutomations({ tasks, flows }), [tasks, flows]);
  const driftById = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const flow of flows) map[flow.id] = permissionSnapshotDrift(flow.permissionSnapshot, snapshot);
    return map;
  }, [flows, snapshot]);

  useEffect(() => {
    if (selectedId && flows.some((flow) => flow.id === selectedId)) return;
    setSelectedId(flows[0]?.id ?? null);
  }, [flows, selectedId]);

  const selected = selectedId ? flows.find((flow) => flow.id === selectedId) ?? null : null;
  const resumeFlow = resumeId ? flows.find((flow) => flow.id === resumeId) ?? null : null;
  const deleteFlow = deleteId ? flows.find((flow) => flow.id === deleteId) ?? null : null;
  const editingFlow = editingId ? flows.find((flow) => flow.id === editingId) ?? null : null;

  const openWizard = (flowId: string | null) => {
    setEditingId(flowId);
    setWizardOpen(true);
  };

  const closeWizard = () => {
    setWizardOpen(false);
    setEditingId(null);
  };

  const act = (flow: Flow, action: FlowAction) => {
    switch (action) {
      case 'run': {
        const result = store.runFlowNow(flow.id);
        if (result === 'success') toast.push({ message: t('flows.runDone'), tone: 'success' });
        else if (result === 'failed') toast.push({ message: t('flows.runFailedToast'), tone: 'danger' });
        else if (result === 'paused') toast.push({ message: t('flows.runPausedToast'), tone: 'warn' });
        break;
      }
      case 'enable':
        store.setFlowStatus(flow.id, 'enable');
        toast.push({ message: t('flows.enabledToast'), tone: 'success' });
        break;
      case 'pause':
        store.setFlowStatus(flow.id, 'manualPause');
        toast.push({ message: t('flows.pausedToast'), tone: 'neutral' });
        break;
      case 'resume':
        if (flow.status === 'autoPaused') {
          setResumeId(flow.id);
        } else {
          store.setFlowStatus(flow.id, 'resume');
          toast.push({ message: t('flows.resumedToast'), tone: 'success' });
        }
        break;
      case 'disable':
        store.setFlowStatus(flow.id, 'disable');
        toast.push({ message: t('flows.disabledToast'), tone: 'neutral' });
        break;
      case 'edit':
        openWizard(flow.id);
        break;
      case 'duplicate': {
        const id = store.duplicateFlow(flow.id);
        if (id) {
          setSelectedId(id);
          toast.push({ message: t('flows.duplicated'), tone: 'success' });
        }
        break;
      }
      case 'delete':
        setDeleteId(flow.id);
        break;
    }
  };

  const suggestionSection =
    suggestions.length > 0 ? (
      <Card padded className="mb-3">
        <div className="row row-gap-2" style={{ alignItems: 'center', gap: 8 }}>
          <Icon name="i-zap" size={14} />
          <span className="fw-500">{t('flows.suggestionsTitle')}</span>
        </div>
        <p className="fs-sm muted mt-1">{t('flows.suggestionsDesc', { threshold: 3, days: 30 })}</p>
        <ul className="flow-list mt-2" aria-label={t('flows.suggestionsTitle')}>
          {suggestions.map((suggestion) => {
            const agentName = agents.find((agent) => agent.id === suggestion.agentId)?.name ?? suggestion.agentId;
            return (
              <li key={suggestion.id} className="card" style={{ padding: '8px 10px' }}>
                <div className="row row-gap-2 wrap" style={{ alignItems: 'center', gap: 8 }}>
                  <span className="fw-500 fs-sm">{intentLabel(suggestion.intentId, t)}</span>
                  <span className="fs-xs subtle">{agentName}</span>
                  <span className="fs-xs subtle tabular">{t('flows.suggestionCount', { count: suggestion.count })}</span>
                  <span className="grow" />
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="i-plus"
                    aria-label={`${t('flows.suggestionCreate')} — ${intentLabel(suggestion.intentId, t)}`}
                    onClick={() => {
                      const id = store.createFlowFromSuggestion(suggestion);
                      if (id) {
                        setSelectedId(id);
                        toast.push({ message: t('flows.suggestionCreated'), tone: 'success' });
                      }
                    }}
                  >
                    {t('flows.suggestionCreate')}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
    ) : null;

  const header = (
    <SectionHeader
      title={t('flows.title')}
      description={t('flows.subtitle')}
      level={1}
      actions={
        <Button variant="primary" icon="i-plus" onClick={() => openWizard(null)}>
          {t('flows.newFlow')}
        </Button>
      }
    />
  );

  if (load.phase === 'loading') {
    return (
      <div className="page">
        {header}
        <div className="flow-loading" role="status" aria-busy="true" aria-label={t('flows.loading')}>
          {[0, 1, 2].map((index) => (
            <Card key={index} padded>
              <div className="row" style={{ gap: 'var(--sp-3)' }}>
                <div className="grow stack" style={{ gap: 8 }}>
                  <Skeleton width="40%" height={14} />
                  <Skeleton width="65%" height={10} />
                </div>
                <Skeleton width={80} height={22} style={{ borderRadius: 'var(--r-pill)' }} />
              </div>
              <div className="mt-3">
                <Skeleton width="50%" height={10} />
              </div>
            </Card>
          ))}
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
          title={t('flows.errorTitle')}
          action={
            <Button variant="secondary" icon="i-refresh" onClick={load.retry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('flows.errorDesc')}
        </Alert>
      </div>
    );
  }

  return (
    <div className="page">
      {header}
      {suggestionSection}

      {flows.length === 0 ? (
        <EmptyState
          icon="i-activity"
          title={t('flows.emptyTitle')}
          description={t('flows.emptyDesc')}
          action={
            <Button variant="primary" icon="i-plus" onClick={() => openWizard(null)}>
              {t('flows.newFlow')}
            </Button>
          }
        />
      ) : (
        <div className="split flow-split">
          <div className="stack" style={{ gap: 'var(--sp-3)' }}>
            <div className="between">
              <span className="fs-sm muted">{t('flows.count', { count: flows.length })}</span>
              <span className="fs-xs subtle">{t('flows.listTitle')}</span>
            </div>
            <div className="flow-list">
              {flows.map((flow) => (
                <FlowRow
                  key={flow.id}
                  flow={flow}
                  selected={flow.id === selectedId}
                  drift={driftById[flow.id] ?? []}
                  onSelect={() => setSelectedId(flow.id)}
                  onAction={(action) => act(flow, action)}
                />
              ))}
            </div>
          </div>

          <div>
            {selected ? (
              <Card padded>
                <FlowDetail
                  flow={selected}
                  agents={agents}
                  drift={driftById[selected.id] ?? []}
                  onAction={(action) => act(selected, action)}
                />
              </Card>
            ) : (
              <EmptyState icon="i-activity" title={t('flows.detailHint')} />
            )}
          </div>
        </div>
      )}

      <FlowWizard
        open={wizardOpen}
        agents={agents}
        snapshot={snapshot}
        editing={editingFlow}
        onClose={closeWizard}
        onCreated={(flowId) => setSelectedId(flowId)}
      />

      <ResumeFlowModal
        flow={resumeFlow}
        drift={resumeFlow ? driftById[resumeFlow.id] ?? [] : []}
        open={resumeFlow !== null}
        onClose={() => setResumeId(null)}
        onResume={() => {
          if (!resumeFlow) return;
          store.setFlowStatus(resumeFlow.id, 'resume');
          toast.push({ message: t('flows.resumedToast'), tone: 'success' });
          setResumeId(null);
        }}
      />

      {deleteFlow ? (
        <Modal
          open
          onClose={() => setDeleteId(null)}
          title={t('flows.deleteTitle', { name: deleteFlow.name })}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleteId(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                icon="i-trash"
                onClick={() => {
                  store.deleteFlow(deleteFlow.id);
                  toast.push({ message: t('flows.deleted'), tone: 'neutral' });
                  setDeleteId(null);
                }}
              >
                {t('flows.deleteConfirm')}
              </Button>
            </>
          }
        >
          <p className="fs-sm muted">{t('flows.deleteBody')}</p>
        </Modal>
      ) : null}
    </div>
  );
}
