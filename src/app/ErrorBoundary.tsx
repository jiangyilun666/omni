import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Alert, Button } from '../design/ui';
import { Icon } from '../design/Icon';
import { translate } from '../core/i18n';

/**
 * Route-level error boundary.
 *
 * The store already guards corrupt data (§9.3), but a render-time exception in a
 * feature would blank the whole window — unacceptable for a product whose core
 * promise is "you can always see what happened". This keeps the shell alive, offers
 * a retry, and says plainly that workspace data was not modified.
 */
interface Props {
  children: ReactNode;
  locale: 'en' | 'zh';
  onReset?: () => void;
}

interface State {
  error: Error | null;
  attempts: number;
  confirmReset: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, attempts: 0, confirmReset: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Console only: the diagnostic package reads logs, and nothing leaves the machine.
    console.error('[omni] render error', error, info.componentStack);
  }

  private retry = (): void => {
    this.setState((current) => ({ error: null, confirmReset: false, attempts: current.attempts + 1 }));
  };

  override render(): ReactNode {
    const { error, attempts, confirmReset } = this.state;
    if (!error) return this.props.children;
    const t = (key: string, params?: Record<string, string | number>) => translate(this.props.locale, key, params);
    return (
      <div className="page page--narrow">
        <div className="card card--padded" style={{ marginTop: 24 }}>
          <div className="row" style={{ gap: 10, marginBottom: 12 }}>
            <span className="empty__icon" style={{ width: 34, height: 34, marginBottom: 0 }}>
              <Icon name="i-alert" size={16} />
            </span>
            <div>
              <div className="fw-600">{t('error.boundary.title')}</div>
              <div className="fs-tag text-3">{t('error.boundary.subtitle')}</div>
            </div>
          </div>
          <Alert tone="warn" title={t('error.boundary.safe')}>
            <span className="mono fs-tag">{error.message}</span>
          </Alert>
          <div className="row mt-4" style={{ gap: 8 }}>
            <Button variant="primary" icon="i-rotate" onClick={this.retry}>
              {t('error.boundary.retry')}
            </Button>
            <Button variant="secondary" icon="i-refresh" onClick={() => window.location.reload()}>
              {t('error.boundary.reload')}
            </Button>
            {this.props.onReset && !confirmReset ? (
              <Button variant="ghost" icon="i-trash" onClick={() => this.setState({ confirmReset: true })}>
                {t('help.reset')}
              </Button>
            ) : null}
            <span className="grow" />
            <span className="fs-tag text-3">{t('error.boundary.attempts', { n: attempts })}</span>
          </div>
          {this.props.onReset && confirmReset ? (
            <Alert tone="danger" title={t('error.boundary.resetWarn')}>
              <div className="row mt-2" style={{ gap: 8 }}>
                <Button
                  variant="danger"
                  size="sm"
                  icon="i-trash"
                  onClick={() => {
                    this.setState({ confirmReset: false });
                    this.props.onReset?.();
                  }}
                >
                  {t('error.boundary.resetConfirm')}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => this.setState({ confirmReset: false })}>
                  {t('common.cancel')}
                </Button>
              </div>
            </Alert>
          ) : null}
          <details className="mt-4">
            <summary className="fs-xs subtle" style={{ cursor: 'pointer' }}>
              {t('error.boundary.details')}
            </summary>
            <pre className="mono mt-2" style={{ whiteSpace: 'pre-wrap', fontSize: 11, color: 'var(--text-3)' }}>
              {error.stack ?? error.message}
            </pre>
          </details>
        </div>
      </div>
    );
  }
}
