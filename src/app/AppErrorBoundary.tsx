/**
 * Last-resort boundary around the application shell.
 *
 * Without it a render error in any page blanked the whole window. The fallback is a
 * calm card that says what happened and what is safe ("your data is not lost"), with
 * "back to chat" (resets the boundary and navigates) and "reload". It never shows raw
 * error text — messages can contain state and secrets.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '../design/ui';
import { Icon } from '../design/Icon';

type Translate = (key: string, params?: Record<string, string | number>) => string;

interface Props {
  t: Translate;
  /** Changes when the route changes, so navigating away clears a previous crash. */
  resetKey: string;
  onReset: () => void;
  children: ReactNode;
}

interface State {
  error: boolean;
}

export class AppErrorBoundary extends Component<Props, State> {
  override state: State = { error: false };

  static getDerivedStateFromError(): State {
    return { error: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Message only (not state); the component stack is useful for the console log.
    console.error('Omni UI error:', error?.message ?? error, info.componentStack);
  }

  override componentDidUpdate(previous: Props): void {
    if (this.state.error && previous.resetKey !== this.props.resetKey) {
      this.setState({ error: false });
    }
  }

  private handleHome = (): void => {
    this.props.onReset();
    this.setState({ error: false });
  };

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    const { t } = this.props;
    return (
      <div className="backdrop" role="alert">
        <div className="backdrop__card">
          <span className="brand__mark" style={{ width: 40, height: 40, borderRadius: 12 }}>
            <Icon name="i-alert" size={22} />
          </span>
          <div className="backdrop__title">{t('crash.title')}</div>
          <p className="backdrop__desc">{t('crash.body')}</p>
          <p className="backdrop__hint">{t('crash.hint')}</p>
          <div className="backdrop__row">
            <Button variant="primary" icon="i-chat" onClick={this.handleHome}>
              {t('crash.back')}
            </Button>
            <Button variant="secondary" icon="i-rotate" onClick={() => window.location.reload()}>
              {t('crash.reload')}
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
