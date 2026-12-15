/**
 * The two states the data itself cannot describe: the boot skeleton and the
 * render error. Both are shared by the list and the workbench so a failure in
 * one surface never blanks the whole app (§9.3).
 */
import { Component, type ReactNode } from 'react';
import { Alert, Button, Card, Skeleton } from '../../design/ui';
import { useT } from '../../core/i18n';

/* ---------------------------------------------------------------- skeleton */

function SkeletonCard() {
  return (
    <Card padded>
      <div className="ag-skeleton-card">
        <div className="row" style={{ gap: 'var(--sp-3)' }}>
          <Skeleton width={40} height={40} style={{ borderRadius: '50%' }} />
          <div className="grow stack" style={{ gap: 6 }}>
            <Skeleton width="55%" height={14} />
            <Skeleton width="40%" height={11} />
          </div>
        </div>
        <Skeleton width="45%" height={11} />
        <div className="row" style={{ gap: 8 }}>
          <Skeleton width={76} height={18} />
          <Skeleton width={64} height={18} />
          <Skeleton width={90} height={18} />
        </div>
        <Skeleton width="100%" height={30} />
      </div>
    </Card>
  );
}

export function AgentsSkeleton({ view = 'cards', count = 6 }: { view?: 'cards' | 'list'; count?: number }) {
  const t = useT();
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="sr-only">{t('agents.loading')}</span>
      {view === 'cards' ? (
        <div className="grid-cards">
          {Array.from({ length: count }, (_, index) => (
            <SkeletonCard key={index} />
          ))}
        </div>
      ) : (
        <Card className="ag-list">
          <div className="stack" style={{ gap: 'var(--sp-3)', padding: 'var(--sp-2) 0' }}>
            {Array.from({ length: count }, (_, index) => (
              <div key={index} className="row" style={{ gap: 'var(--sp-3)' }}>
                <Skeleton width={30} height={30} style={{ borderRadius: '50%' }} />
                <Skeleton width="22%" height={12} />
                <Skeleton width="12%" height={12} />
                <Skeleton width="16%" height={12} />
                <div className="grow" />
                <Skeleton width={80} height={26} />
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- error */

export function AgentsErrorPanel({ message, onRetry }: { message?: string; onRetry: () => void }) {
  const t = useT();
  return (
    <Alert
      tone="danger"
      title={t('agents.error.title')}
      action={
        <Button variant="secondary" size="sm" icon="i-refresh" onClick={onRetry}>
          {t('agents.error.retry')}
        </Button>
      }
    >
      <div>{t('agents.error.desc')}</div>
      {message ? <div className="mono mt-1">{message}</div> : null}
    </Alert>
  );
}

interface BoundaryProps {
  children: ReactNode;
}

interface BoundaryState {
  error: Error | null;
}

/**
 * A render-time failure inside these surfaces is contained: the shell, the
 * sidebar and the rest of the workspace keep working, and retry re-mounts.
 */
export class AgentsErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  constructor(props: BoundaryProps) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="page">
          <AgentsErrorPanel
            message={this.state.error.message}
            onRetry={() => {
              this.setState({ error: null });
            }}
          />
        </div>
      );
    }
    return this.props.children;
  }
}
