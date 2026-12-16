/**
 * Seed demo data ships in English (it is product demo content, not user content). In the
 * Chinese interface those display names should read Chinese. A small shared mapping keeps
 * every surface — sidebar, task list, task detail, replay, flow list, chat approval cards —
 * consistent. Only exact seed strings are mapped; anything the user wrote never matches
 * and passes through unchanged.
 */
export type SeedTranslate = (key: string, params?: Record<string, string | number>) => string;

export const SEED_LABELS: Record<string, string> = {
  'Head of Platform': 'seed.user.title',
  'Review open pull requests': 'seed.task.reviewPr',
  'Triage the inbox': 'seed.task.inbox',
  'Morning inbox brief': 'seed.flow.morningBrief',
  'Approval backlog reminder': 'seed.flow.inboxOverflow',
  'Inbox overflow watch': 'seed.flow.inboxOverflow',
  'Weekly report to Notion': 'seed.flow.weeklyReport',
  'Inbox triage for the week': 'seed.session.inbox',
  'Review the billing PRs': 'seed.session.reviewPr',
  'OAuth 2.0 (device flow)': 'seed.cred.oauthDevice',
  'OAuth 2.0 (integration token)': 'seed.cred.oauthToken',
  'workspace + settings + memory': 'seed.backup.scope',
  'Personal access token (GitHub)': 'seed.cred.githubPat',
  'Personal access token (self-hosted)': 'seed.cred.giteaPat',
  'OneBot 11 HTTP gateway (QQ)': 'seed.cred.onebot',
  'Notion integration token': 'seed.cred.notionToken',
};

export function agentRoleLabel(agent: { role: string; roleKey?: string }, t: SeedTranslate): string {
  if (agent.roleKey) {
    const localized = t(agent.roleKey);
    if (localized && localized !== agent.roleKey) return localized;
  }
  return agent.role;
}

export function seedLabel(value: string, t: SeedTranslate): string {
  const key = SEED_LABELS[value];
  if (!key) return value;
  const localized = t(key);
  return localized && localized !== key ? localized : value;
}
