/**
 * Small prompt composer for the workbench (§6.6). It is intentionally not the
 * full chat composer: one employee, one thread, Enter to send.
 */
import { useState } from 'react';
import type { Agent } from '../../core/types';
import { Button, Textarea } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useT } from '../../core/i18n';
import { useStore } from '../../app/store-context';

export function AgentComposer({ agent }: { agent: Agent }) {
  const t = useT();
  const store = useStore();
  const [text, setText] = useState('');

  const blocked = agent.status === 'paused' || agent.status === 'disabled' || agent.status === 'offline';
  const statusLabel = t(`agentStatus.${agent.status}`);

  function send() {
    const trimmed = text.trim();
    if (!trimmed || blocked) return;
    const taskId = store.sendPrompt(trimmed, agent.id);
    if (taskId) setText('');
  }

  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="wb-composer">
        <Textarea
          value={text}
          rows={2}
          disabled={blocked}
          aria-label={t('workbench.composer.placeholder', { name: agent.name })}
          placeholder={t('workbench.composer.placeholder', { name: agent.name })}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
        />
        <Button variant="primary" icon="i-send" onClick={send} disabled={blocked || text.trim().length === 0}>
          {t('workbench.composer.send')}
        </Button>
      </div>
      <div className="wb-composer__foot">
        {blocked ? (
          <span className="wb-composer__blocked">
            <Icon name="i-alert" size={12} />
            {t('workbench.composer.blocked', { status: statusLabel })}
          </span>
        ) : (
          <span>{t('workbench.composer.hint')}</span>
        )}
      </div>
    </div>
  );
}
