# Omni — build contracts for parallel work

Read this before touching code. It is the contract between the shell (owned by
the Lead) and each feature page.

## 0. Non-negotiables (they come straight from the design document)

- **No emoji, no gradients, no neon, no glow** (§5.1). Icons come only from
  `src/design/Icon.tsx`.
- **Colour comes only from CSS variables** in `src/design/tokens.css`. Never
  hardcode a hex value in a component.
- **Risk is never colour-only** (§5.2/§9.5): pair colour with an icon and text.
- **Every user-visible string is translated** — English + Simplified Chinese,
  identical key sets. Register your table next to your feature. Never inline a
  Chinese or English sentence in JSX (numbers/formats are fine).
- **Every screen needs four states**: loading (skeleton), empty (guidance +
  action), error (reason + recovery), and the happy path (§9.3).
- **WCAG AA**: focus is always visible (the primitives handle it), tap targets
  ≥ 28px, colour is never the only signal, `aria-label` on icon-only buttons.
- **Do not invent components.** Compose from `src/design/ui.tsx`. If something is
  genuinely missing, add it there (one small, generic component) and mention it
  in your final message.

## 1. Architecture

```
src/core/…            domain: types, machines, policy, engine, store, i18n
src/design/…          tokens.css, base.css, ui.css, Icon.tsx, ui.tsx
src/app/…             shell: providers, title bar, sidebar, router
src/features/<area>/  one folder per surface, owned by exactly one person
tests/…               vitest (node environment, no DOM)
```

React 19 + TypeScript strict (`noUncheckedIndexedAccess` is ON: array/index
access yields `T | undefined`). No router library: navigation is a string in the
store. No CSS-in-JS: plain CSS files imported by the component.

## 2. Reading state

```tsx
import { useAppState, useSnapshot, useStore } from '../../app/store-context';

const tasks = useAppState((s) => s.tasks);        // re-renders on any mutation
const store = useStore();                          // call imperative actions
store.navigate('task', { id: task.id });
```

The store (`src/core/store/store.ts`) is the only writer. Do **not** mutate
`store.state` directly, ever — add or call an action. If an action you need is
missing, add it to `OmniStore` following the existing style (mutate → `touch()`),
and say so in your final message.

Useful actions already available: `navigate`, `setUi`, `setSettings`,
`setLocale`, `setTheme`, `openApprovalDetail`, `approve`, `reject`,
`batchApprove`, `batchReject`, `expireApproval`, `createRule`, `toggleRule`,
`deleteRule`, `pauseTask`, `resumeTask`, `cancelTask`, `retryTask`, `undoTask`,
`compensateTask`, `confirmTask`, `rejectTask`, `pauseAgent`, `resumeAgent`,
`stopAgent`, `setAgentEnabled`, `hireAgent`, `deleteAgent`, `setFlowStatus`,
`createFlow`, `deleteFlow`, `runFlowNow`, `installSkill`, `uninstallSkill`,
`updateSkill`, `rollbackSkill`, `acceptSkillPermissions`, `connectService`,
`revokeCredential`, `tightenScope`, `rotateToken`, `forgetMemory`,
`refreshMemory`, `flagMemory`, `editMemory`, `engageEStop`, `releaseEStop`,
`markNotificationRead`, `markAllNotificationsRead`, `search`, `createBackup`,
`createDiagnosticPackage`, `record` (audit).

## 3. Translation

```tsx
import { registerMessages, useT } from '../../core/i18n';

registerMessages({
  en: { 'approvals.title': 'Approvals', 'approvals.empty': 'Nothing to approve' },
  zh: { 'approvals.title': '审批', 'approvals.empty': '没有待批事项' },
});

export default function ApprovalsPage() {
  const t = useT();
  return <h1>{t('approvals.title')}</h1>;
}
```

`t(key, { n: 3 })` interpolates `{n}`. ICU-lite plurals are supported:
`'{count, plural, one {# task} other {# tasks}}'`.

Existing shared keys you should reuse instead of duplicating: `common.*`,
`status.*` (task statuses), `agentStatus.*`, `approvalStatus.*`, `flowStatus.*`,
`risk.low|medium|high`, `reversibility.*`, `error.<CODE>` for every §8.4 error
code, `dryrun.*`, `reason.*`, `redline.*`.

Formatting helpers: `const { formatNumber, formatDate, formatRelative } = useI18n();`

## 4. UI primitives (`src/design/ui.tsx`)

```
Button({variant:'primary'|'secondary'|'ghost'|'danger'|'danger-ghost'|'text',
        size:'sm'|'md'|'lg', icon?, iconRight?, loading?, block?})
IconButton({icon, label  /* required */, size?, tone?})
Field({label, hint, error, htmlFor})  Input  Textarea  Select  SearchInput
Switch({checked,onChange,label,description})  Checkbox({checked,onChange,label})
Badge({tone})  RiskChip({level, lang})  ReversibilityTag({kind, lang})
StatusDot({tone:'idle'|'working'|'duty'|'error'|'offline', label})
Progress({value, tone})  Card({padded, interactive, as})  SectionHeader
EmptyState({icon,title,description,action})  Skeleton  Avatar({name,size,square})
Chip  Kbd  Divider  Alert({tone,title,action})  Modal({open,onClose,title,description,footer,size})
Dropdown({items, trigger?, label?, icon?})  Tabs  Segmented  Tooltip({label})
useToast()  → toast.push({ message, tone, action:{label,onAction}, duration })
KeyValue({items:[{k,v}]})  CopyButton({text})  Spinner
```

Layout classes in `ui.css`: `.page` (+`--wide`, `--narrow`), `.split` (list +
detail two-column), `.grid-cards`, `.list`, `.list-row` (+`--active`), `.kv`,
`.sechead`, `.table`. Utilities: `.grow`, `.row`, `.stack`, `.truncate`,
`.muted`, `.subtle`, `.mono`, `.tabular`, `.fs-xs|sm|tag`, `.fw-500|600`,
`.mt-1…mt-6`, `.mb-1…mb-6`, `.between`, `.center`, `.wrap`.

## 5. Status → label + tone helpers

```tsx
t(`status.${task.status}`)                 // task
t(`agentStatus.${agent.status}`)           // employee
t(`approvalStatus.${approval.status}`)     // approval
t(`flowStatus.${flow.status}`)             // flow
t(`error.${errorCode}`)                    // any §8.4 code
```

Task status → `Badge` tone: success for `succeeded|rolledBack|compensated`,
danger for `failed|timedOut|rollbackFailed|compensationFailed|manual`, warn for
`awaitingApproval|inApproval|awaitingConfirm|paused`, neutral for
`queued|planning|cancelled`, accent for `executing`.

## 6. Page shape (the shell provides the title bar, sidebar and padding)

```tsx
export default function XPage() {
  return (
    <div className="page">
      <SectionHeader title={t('x.title')} description={t('x.desc')} actions={…} />
      …
    </div>
  );
}
```

The shell already scrolls the main region. Do not add your own global scroll
container; use `.split` or plain blocks.

## 7. Done means

- `pnpm typecheck` clean, `pnpm build` clean.
- Routes render with real seed data: no placeholder text left.
- Loading/empty/error handled.
- English and Chinese both complete (your table's key sets are identical).
- 1440×900 and 1024×768 both look right (no horizontal scroll, no clipped text).
- All interactive elements reachable by keyboard; icon-only buttons labelled.
