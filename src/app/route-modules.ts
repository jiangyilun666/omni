/**
 * Route module registry.
 *
 * One place that knows how to load each surface, so the router, the idle prefetcher
 * and the bundled analysis all agree. Keeping the importers here (rather than inline
 * in `lazy()` calls) is what makes prefetching possible at all.
 */

export const routeModules = {
  approvals: () => import('../features/approvals/ApprovalsPage'),
  tasks: () => import('../features/tasks/TasksPage'),
  task: () => import('../features/tasks/TaskDetailPage'),
  observability: () => import('../features/observability/ObservabilityPage'),
  agents: () => import('../features/agents/AgentsPage'),
  workbench: () => import('../features/agents/WorkbenchPage'),
  credentials: () => import('../features/credentials/CredentialsPage'),
  settings: () => import('../features/settings/SettingsPage'),
  skills: () => import('../features/skills/SkillsPage'),
  flows: () => import('../features/flows/FlowsPage'),
  memory: () => import('../features/memory/MemoryPage'),
} as const;

export type RouteModuleId = keyof typeof routeModules;

/** Order matters: the surfaces a new user is most likely to open next come first. */
const PREFETCH_ORDER: RouteModuleId[] = [
  'approvals',
  'tasks',
  'agents',
  'settings',
  'observability',
  'flows',
  'memory',
  'skills',
  'credentials',
  'task',
  'workbench',
];

/**
 * Warm the route chunks after first paint.
 *
 * Without this a first visit to a lazy route pays the chunk fetch (~250 ms on a warm
 * localhost), which blows the §12 "interaction < 100 ms" budget. Prefetching on idle
 * keeps the initial payload small *and* the transitions instant.
 */
export function prefetchRoutes(loaders: RouteModuleId[] = PREFETCH_ORDER): void {
  const run = (index: number) => {
    if (index >= loaders.length) return;
    const id = loaders[index] as RouteModuleId;
    void routeModules[id]()
      .catch(() => undefined)
      .finally(() => schedule(() => run(index + 1)));
  };
  schedule(() => run(0));
}

function schedule(task: () => void): void {
  const idle = (globalThis as { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number })
    .requestIdleCallback;
  if (typeof idle === 'function') {
    idle(task, { timeout: 1200 });
    return;
  }
  setTimeout(task, 120);
}
