/**
 * Approvals centre — the human-confirmation surface of the trust system (§6.4).
 *
 * Two tabs: the inbox of things that need your word, and the auto-approval
 * rules that let one narrow low-risk action skip the queue. The shell owns the
 * title bar, the e-stop banner and the padding; this page owns `.page .split`
 * and repeats the freeze warning here because it is what disables this screen.
 */
import { useState } from 'react';
import { useAppState } from '../../app/store-context';
import { useT } from '../../core/i18n';
import { Alert, SectionHeader, Tabs } from '../../design/ui';
import './approvals.css';
import { InboxTab } from './InboxTab';
import { RulesTab } from './RulesTab';
import { INBOX_STATUSES } from './shared';

type TabId = 'inbox' | 'rules';

export default function ApprovalsPage() {
  const t = useT();
  const [tab, setTab] = useState<TabId>('inbox');
  const eStop = useAppState((state) => state.eStop);
  const waiting = useAppState(
    (state) => state.approvals.filter((approval) => INBOX_STATUSES.includes(approval.status)).length,
  );
  const ruleCount = useAppState((state) => state.approvalRules.length);

  return (
    <div className="page">
      <SectionHeader level={1} title={t('appr.title')} description={t('appr.desc')} />

      {eStop ? (
        <div className="mb-4">
          <Alert tone="danger" title={t('appr.estop.title')}>
            {t('appr.estop.body')}
          </Alert>
        </div>
      ) : null}

      <Tabs
        value={tab}
        onChange={(id) => setTab(id === 'rules' ? 'rules' : 'inbox')}
        tabs={[
          { id: 'inbox', label: t('appr.tab.inbox'), count: waiting, icon: 'i-inbox' },
          { id: 'rules', label: t('appr.tab.rules'), count: ruleCount, icon: 'i-shield' },
        ]}
      />
      <div className="mt-4">{tab === 'inbox' ? <InboxTab /> : <RulesTab />}</div>
    </div>
  );
}
