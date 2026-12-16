import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './design/tokens.css';
import './design/base.css';
import './design/ui.css';
import './design/motion.css';
import './app/shell.css';
import './app/shell-strings';
import './features/chat/strings';
import { App } from './app/App';
import { OmniStore } from './core/store/store';
import { FetchTransport } from './core/net/transport';
import { ConnectorRegistry } from './core/connectors/types';
import { GitHubConnector } from './core/connectors/github';
import { OneBotConnector } from './core/connectors/onebot';
import { NotionConnector } from './core/connectors/notion';
import { GiteaConnector } from './core/connectors/gitea';
import { sharedSecretStore } from './app/secrets';
import { readWindowRole } from './app/window-role';
import { requestWindowCommand } from './app/desktop-bridge';
import { createAuditJournalPort, loadAuditJournal } from './app/audit-journal';

/**
 * The renderer always builds the product the same way: a fetch transport (inert
 * until a provider is configured — the request ledger proves it) and the shared
 * secret store, so Settings and the planner resolve the same vault reference.
 */
const transport = new FetchTransport({ configuredBases: [] });
/**
 * The real GitHub adapter is always registered: it answers `CONN_NOT_CONNECTED`
 * immediately when no token is sealed, and the store then falls back to the
 * simulator with an audit note. So the shipped build behaves exactly as before until
 * the user actually connects an account — and the moment one exists, real calls
 * happen through the same policy, approval and audit path.
 */
const connectors = new ConnectorRegistry({ adapters: [new GitHubConnector(), new OneBotConnector(), new NotionConnector(), new GiteaConnector()] });
/**
 * Durable audit journal port. Only the Electron bridge offers `auditAppend`; in the
 * browser preview (and tests) the port is undefined and the store stays localStorage-only.
 */
const auditJournal =
  typeof window !== 'undefined' ? createAuditJournalPort(window.omni) : undefined;
const store = new OmniStore({
  connectors,
  transport,
  readSecret: (ref) => sharedSecretStore().get(ref),
  secretStore: sharedSecretStore(),
  ...(auditJournal ? { auditJournal } : {}),
  shellCommands: {
    minimize: () => requestWindowCommand('minimize-main'),
    ...(typeof window !== 'undefined' && window.omni?.openApp
      ? { openApp: (app: 'wechat' | 'qq') => window.omni!.openApp!(app) }
      : {}),
    ...(typeof window !== 'undefined' && window.omni?.writeClipboard
      ? { writeClipboard: (text: string) => window.omni!.writeClipboard!(text) }
      : {}),
  },
  windowRole: (() => {
    const role = readWindowRole();
    return role === 'main' || role === 'mini' ? role : 'main';
  })(),
});

/** Exposed for QA and for the diagnostics panel; harmless in production. */
declare global {
  interface Window {
    __omni?: OmniStore;
    /** Set by the inline splash script in index.html. */
    __omniSplashLeave?: () => void;
  }
}
window.__omni = store;

// Reconcile the durable journal with localStorage without blocking the first paint.
// loadAuditJournal never rejects and is a no-op when the desktop bridge is absent.
if (typeof window !== 'undefined' && window.omni) {
  void loadAuditJournal(window.omni, store).catch(() => undefined);
}

const container = document.getElementById('root');
if (!container) throw new Error('#root missing');

createRoot(container).render(
  <StrictMode>
    <App store={store} />
  </StrictMode>,
);

// Hand the window over from the inline splash. It is a greeting, not a gate: it leaves
// on its own beat (shorter when the user asked for less motion) or on any input, and the
// 8s timer in index.html is only a safety net.
const prefersReduced =
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
window.setTimeout(() => window.__omniSplashLeave?.(), prefersReduced ? 200 : 1250);
