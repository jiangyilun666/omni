import { useMemo } from 'react';
import { useT } from '../../core/i18n';
import { CopyButton, IconButton, Spinner } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useAppState, useStore } from '../../app/store-context';
import { PlanCard } from './PlanCard';
import { useTypewriter } from './useTypewriter';
import type { Message } from '../../core/types';
import type { IconId } from '../../design/Icon';
import { featuredCapabilities } from '../../core/engine/capabilities';
import { INTENTS } from '../../core/engine/intents';
import { ShellMark } from '../../app/ShellMark';
import { MessageExtras, type ChatVariant } from './ChatCards';
import { ClarifyCard } from './ClarifyCard';
import { BriefingCard } from './Briefing';
import { DigestCard } from './DigestCard';

/** One line of "how it behaves" per capability, keyed by intent id. */
const INTENT_HINT: Record<string, string> = {
  reviewPr: 'cap.review.hint',
  triageIssues: 'cap.issues.hint',
  triageInbox: 'cap.inbox.hint',
  weeklyReport: 'cap.report.hint',
  syncNotion: 'cap.notion.hint',
  backupWorkspace: 'cap.backup.hint',
  cleanupFiles: 'cap.cleanup.hint',
  research: 'cap.research.hint',
};



/**
 * What the product can actually do today, offered as things to try. This is the answer to
 * "what can you do?" — a list of actions, not a marketing paragraph, and every row sends
 * the corresponding prompt through the same input path.
 */
const CAPABILITY_ICON: Record<string, IconId> = {
  reviewPr: 'i-gitpr',
  triageIssues: 'i-gitpr',
  triageInbox: 'i-mail',
  weeklyReport: 'i-file',
  syncNotion: 'i-db',
  backupWorkspace: 'i-archive',
  cleanupFiles: 'i-archive',
  research: 'i-globe',
};

export function MessageThread({
  sessionId,
  compact,
  onEdit,
  onSaveShortcut,
  variant = 'main',
}: {
  sessionId: string;
  compact?: boolean;
  onEdit?: (text: string) => void;
  onSaveShortcut?: (text: string) => void;
  variant?: ChatVariant;
}) {
  const store = useStore();
  const t = useT();
  const messages = useAppState((state) =>
    state.messages.filter((message) => message.sessionId === sessionId).sort((a, b) => a.createdAt - b.createdAt),
  );
  const planning = useAppState((state) => (state.runtime.pending ?? []).some((entry) => entry.sessionId === sessionId));
  // Tasks whose planner is waiting for the user's answer (RFC-005). The card reads the
  // live task, so it disappears the moment the answer is submitted.
  const clarifying = useAppState((state) =>
    state.tasks
      .filter((task) => task.sessionId === sessionId && task.status === 'awaitingInput' && (task.questions?.length ?? 0) > 0)
      .map((task) => task.id),
  );
  const lastAssistantId = useMemo(
    () => [...messages].reverse().find((message) => message.role === 'assistant')?.id,
    [messages],
  );

  return (
    <div className={`thread${compact ? ' thread--compact mini-thread' : ''}`}>
      {messages.map((message, index) => {
        // A burst from the same author is one train of thought: one header, tighter
        // spacing. Five-minute buckets keep the timestamps meaningful.
        const previous = messages[index - 1];
        const grouped = Boolean(
          previous &&
            previous.role === message.role &&
            message.role === 'assistant' &&
            message.createdAt - previous.createdAt < 5 * 60_000 &&
            !message.planId &&
            !previous.planId,
        );
        return message.role === 'user' ? (
          <UserMessage key={message.id} message={message} onEdit={onEdit} onSaveShortcut={onSaveShortcut} />
        ) : (
          <AssistantMessage
            key={message.id}
            message={message}
            animate={message.id === lastAssistantId}
            compact={compact}
            grouped={grouped}
            variant={variant}
          />
        );
      })}
      {clarifying.map((taskId) => (
        <ClarifyCard key={taskId} taskId={taskId} />
      ))}
      {planning ? (
        <div className="msg">
          <div className="msg__head">
            <span className="brand__mark" style={{ width: 18, height: 18, borderRadius: 6 }}>
              <Icon name="i-command" size={10} />
            </span>
            <span className="msg__who">{t('chat.omni')}</span>
            <span className="msg__time">{t('chat.thinking')}…</span>
          </div>
          <div className="row" style={{ gap: 8, color: 'var(--text-3)' }}>
            <span className="thinking-scan" aria-hidden="true" />
            <span className="fs-xs">{t('chat.thinking')}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function UserMessage({
  message,
  onEdit,
  onSaveShortcut,
}: {
  message: Message;
  onEdit?: (text: string) => void;
  onSaveShortcut?: (text: string) => void;
}) {
  const t = useT();
  const time = new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <div className="msg msg--user">
      <div className="msg__bubble">{message.content}</div>
      {message.attachments.length > 0 ? (
        <div className="msg__attachments">
          {message.attachments.map((attachment) => (
            <span className="attachment" key={attachment.id}>
              <Icon name={attachment.mime.startsWith('image/') ? 'i-image' : 'i-file'} size={12} />
              <span className="truncate">{attachment.name}</span>
            </span>
          ))}
        </div>
      ) : null}
      <div className="msg__actions">
        <span className="msg__time">{time}</span>
        <CopyButton text={message.content} label={t('common.copy')} />
        {onEdit ? (
          <IconButton icon="i-edit" label={t('chat.editHint')} size="sm" onClick={() => onEdit(message.content)} />
        ) : null}
        {onSaveShortcut ? (
          <IconButton
            icon="i-zap"
            label={t('chat.shortcut.saveFromMessage')}
            size="sm"
            onClick={() => onSaveShortcut(message.content)}
          />
        ) : null}
      </div>
    </div>
  );
}

function AssistantMessage({
  message,
  animate,
  compact,
  grouped,
  variant,
}: {
  message: Message;
  animate: boolean;
  compact?: boolean;
  grouped?: boolean;
  variant: ChatVariant;
}) {
  const store = useStore();
  const t = useT();
  const fresh = Date.now() - message.createdAt < 20_000;
  const planning = useAppState((state) => (state.runtime.pending ?? []).some((entry) => entry.sessionId === message.sessionId));
  // Readiness comes from the vault, not from a constant: an expired or revoked credential
  // must remove its row from the card, and a newly connected service must add one.
  const credentials = useAppState((state) => state.credentials);
  const connectorsReady = (service: string): boolean =>
    credentials.some((credential) => credential.service === service && (credential.status === 'active' || credential.status === 'expiring'));
  const typing = animate && fresh && !message.stopped && !planning;
  const { shown, typing: isTyping, stop } = useTypewriter(message.content, typing, compact ? 6 : 4, 16);
  const time = new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <div className={`msg msg--assistant${grouped ? ' msg--grouped' : ''}`}>
      {grouped ? null : (
      <div className="msg__head">
        <span className="brand__mark" style={{ width: 18, height: 18, borderRadius: 6 }}>
          <ShellMark size={12} />
        </span>
        <span className="msg__who">{t('chat.omni')}</span>
        <span className="msg__time">{time}</span>
      </div>
      )}
      {message.meta === 'digest' ? (
        <DigestCard />
      ) : (
        <div className="msg__body">
          {shown}
          {isTyping ? <span className="typing-caret" aria-hidden /> : null}
        </div>
      )}
      {message.stopped ? (
        <span className="msg__stopped">
          <Icon name="i-stop" size={11} />
          {t('chat.stopped')}
        </span>
      ) : null}
      {message.meta === 'capabilities' ? (
        <div className="capabilities">
          {featuredCapabilities({
            limit: 4,
            readiness: { isConnected: (service) => connectorsReady(service) },
          }).map((intent) => (
            <button
              key={intent.id}
              type="button"
              className="capabilities__row"
              onClick={() => store.sendPrompt(t(intent.suggestionKey ?? intent.titleKey))}
            >
              <span className="capabilities__icon">
                <Icon name={CAPABILITY_ICON[intent.id] ?? 'i-sparkle'} size={13} />
              </span>
              <span className="capabilities__text">
                <span className="capabilities__title">{t(intent.titleKey)}</span>
                <span className="capabilities__hint">{t(INTENT_HINT[intent.id] ?? 'chat.capabilitiesIntro')}</span>
              </span>
              <span className="capabilities__go">{t('chat.tryIt')}</span>
            </button>
          ))}
        </div>
      ) : null}
      {message.meta === 'briefing' ? <BriefingCard /> : null}
      <MessageExtras message={message} variant={variant} />
      {message.planId ? <PlanCard planId={message.planId} compact={compact} /> : null}
      <div className="msg__actions">
        <CopyButton text={message.content} label={t('common.copy')} />
        <IconButton
          icon="i-rotate"
          label={t('chat.regenerate')}
          size="sm"
          onClick={() => {
            const previous = store.state.messages
              .filter((entry) => entry.sessionId === message.sessionId && entry.createdAt <= message.createdAt && entry.role === 'user')
              .pop();
            if (previous) store.sendPrompt(previous.content);
          }}
        />
        {isTyping ? (
          <IconButton icon="i-stop" label={t('chat.stop')} size="sm" onClick={stop} />
        ) : null}
      </div>
    </div>
  );
}
