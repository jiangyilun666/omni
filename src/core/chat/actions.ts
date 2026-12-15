/**
 * The chat-action allowlist.
 *
 * Actions attached to a message are rendered as chips, and some of them execute code.
 * Nothing outside this registry may execute: a command must be one of the explicitly
 * safe UI operations, a panel must name an existing panel/settings section, a route must
 * be a known page, an external link must be https, and a `send` action may only re-route
 * text back through the normal prompt pipeline (never send anything itself).
 *
 * Notably forbidden as commands: approving/rejecting an approval, sending, deleting,
 * revoking, authorising. Those only ever happen from an explicit card/dialog and go
 * through the policy kernel.
 */

export const CHAT_ROUTES = new Set([
  'chat', 'history', 'search', 'tasks', 'task', 'approvals', 'agents', 'workbench', 'flows',
  'observability', 'memory', 'skills', 'credentials', 'settings', 'help', 'backups', 'developer', 'org',
]);

export const CHAT_PANELS = new Set(['tasks', 'approvals', 'credentials']);

export const SETTINGS_SECTIONS = new Set([
  'profile', 'appearance', 'workspace', 'shortcuts', 'mini', 'notifications', 'backup',
  'privacy', 'models', 'network', 'updates', 'diagnostics', 'security', 'experimental',
  'about', 'organization',
]);

/** Commands that only change how the app looks or where you are — no side effects outside. */
const SAFE_COMMANDS: RegExp[] = [
  /^new-chat$/,
  /^mode:(standard|pro)$/,
  /^theme:(light|dark|system)$/,
  /^locale:(en|zh)$/,
  /^replay-onboarding$/,
  /^open-search$/,
  /^show-mini$/,
  /^open-app:(wechat|qq)$/,
];

/** Commands that act on a specific, echoed task target. */
const TARGETED_COMMANDS: RegExp[] = [/^task:stop:[A-Za-z0-9_-]+$/, /^task:retry:[A-Za-z0-9_-]+$/];

/** Commands that must never be expressible as a chat chip, whichever caller builds one. */
const FORBIDDEN_COMMAND = /^(approve|reject|confirm|send|email|delete|remove|revoke|rotate|authorize|grant|install|uninstall|deploy|rollback|restore|quit)/i;

export interface ActionLike {
  kind: string;
  id: string;
  force?: string;
  text?: string;
}

export function isAllowedChatAction(action: ActionLike): boolean {
  if (!action || typeof action.id !== 'string') return false;
  switch (action.kind) {
    case 'command': {
      if (FORBIDDEN_COMMAND.test(action.id)) return false;
      return [...SAFE_COMMANDS, ...TARGETED_COMMANDS].some((pattern) => pattern.test(action.id));
    }
    case 'panel': {
      if (CHAT_PANELS.has(action.id)) return true;
      if (action.id.startsWith('settings:')) return SETTINGS_SECTIONS.has(action.id.slice('settings:'.length));
      if (action.id.startsWith('task:')) return /^task:[A-Za-z0-9_-]+$/.test(action.id);
      return false;
    }
    case 'route':
      return CHAT_ROUTES.has(action.id);
    case 'external':
      return /^https:\/\//i.test(action.id);
    case 'send':
      // Only re-routing: the text goes back through the same router/planner/policy path.
      // A send chip can never cause an external action by itself.
      return (action.force === 'task' || action.force === 'answer') && typeof action.text === 'string' && action.text.trim().length > 0;
    default:
      return false;
  }
}
