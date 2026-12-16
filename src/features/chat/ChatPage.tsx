import { useEffect, useRef, useState } from 'react';
import './chat.css';
import { useT } from '../../core/i18n';
import { Chip, useToast } from '../../design/ui';
import { Icon, type IconId } from '../../design/Icon';
import { INTENTS, detectIntent, parseQQImageCommand } from '../../core/engine/intents';
import { useAppState, useStore } from '../../app/store-context';
import { ShellMark } from '../../app/ShellMark';
import { MessageThread } from './MessageThread';
import { Composer, type ComposerSubmit } from './Composer';
import { ChatDrawer } from './ChatDrawer';
import { exportSession } from './export-action';
import { ShortcutManager } from './ShortcutManager';
import { ShortcutFillDialog } from './ShortcutFillDialog';
import { extractPlaceholders, suggestShortcutName } from '../../core/chat/shortcuts';
import type { Shortcut } from '../../core/types';

// Chips above the composer (like a category row): one per common kind of work.
const MODE_ICONS: Record<string, IconId> = {
  reviewPr: 'i-gitpr',
  triageInbox: 'i-mail',
  weeklyReport: 'i-file',
  research: 'i-globe',
  backupWorkspace: 'i-archive',
};
const SUGGESTIONS = ['reviewPr', 'triageInbox', 'weeklyReport', 'research', 'backupWorkspace'];
/** Questions, not jobs. Same input, same pipeline — they just route to an answer. */
const EXPLORE: { prompt: string; labelKey: string; icon: IconId }[] = [
  { prompt: 'what can you do', labelKey: 'chat.anchorWhat', icon: 'i-sparkle' },
  { prompt: 'who are you', labelKey: 'chat.anchorWho', icon: 'i-user' },
  { prompt: '新人须知', labelKey: 'chat.anchorBriefing', icon: 'i-help' },
];

/** Read a user-picked File as base64 (without the data: URL prefix). */
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('ATT_FILE_INVALID'));
    reader.readAsDataURL(file);
  });
}

export function ChatPage() {
  const store = useStore();
  const t = useT();
  const toast = useToast();
  const [value, setValue] = useState('');
  const [shortcutOpen, setShortcutOpen] = useState(false);
  const [shortcutDraft, setShortcutDraft] = useState<{ name: string; prompt: string } | null>(null);
  const [fillShortcut, setFillShortcut] = useState<Shortcut | null>(null);
  const shortcuts = useAppState((state) => state.shortcuts);
  const sessionId = useAppState((state) => state.ui.selectedSessionId);
  const session = useAppState((state) => state.sessions.find((entry) => entry.id === state.ui.selectedSessionId));
  const messages = useAppState((state) =>
    state.messages.filter((message) => message.sessionId === state.ui.selectedSessionId),
  );
  const planning = useAppState((state) => (state.runtime.pending ?? []).some((entry) => entry.sessionId === state.ui.selectedSessionId));
  const activeTask = useAppState((state) =>
    [...state.tasks]
      .reverse()
      .find(
        (task) =>
          task.sessionId === state.ui.selectedSessionId &&
          ['queued', 'planning', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing'].includes(task.status),
      ),
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const empty = messages.length === 0;

  useEffect(() => {
    if (session?.draft && !value) setValue(session.draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const [pinned, setPinned] = useState(true);

  /**
   * Auto-scroll only while the user is at the bottom. Reading back through a transcript
   * is a legitimate thing to do mid-run; yanking the viewport down because a step
   * finished is the single most annoying thing a chat UI can do.
   */
  const onScroll = () => {
    const node = scrollRef.current;
    if (!node) return;
    const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    setPinned(atBottom);
  };

  useEffect(() => {
    const node = scrollRef.current;
    if (!node || !pinned) return;
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
  }, [messages.length, planning, pinned]);

  const jumpToLatest = () => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
    setPinned(true);
  };

  /**
   * Send: for QQ local image/file commands the selected File is read to base64 and
   * registered with the store's in-memory attachment registry; only its metadata is
   * carried into the plan/approval. Everything else is unchanged.
   */
  const submit = async (payload: ComposerSubmit) => {
    const text = payload.text;
    const intentId = detectIntent(text).intent.id;
    const files = payload.files ?? [];
    let localAttachment: { id: string; name: string; mime: string; size: number; kind: 'image' | 'file' } | undefined;
    let chosenAttachmentId: string | undefined;
    const imageFile =
      intentId === 'sendQQImage' && !parseQQImageCommand(text).imageUrl
        ? files.find((entry) => ['image/png', 'image/jpeg', 'image/webp'].includes(entry.file.type))
        : undefined;
    const fileAttachment = intentId === 'sendQQFile' ? files.find((entry) => !entry.file.type.startsWith('image/')) : undefined;
    const picked = imageFile ?? fileAttachment;
    const isImagePick = Boolean(imageFile);
    if (picked) {
      try {
        const base64 = await fileToBase64(picked.file);
        const registered = store.registerLocalAttachment({
          name: picked.file.name,
          mime: picked.file.type || 'application/octet-stream',
          size: picked.file.size,
          base64,
        });
        if (registered.ok) {
          localAttachment = registered.attachment;
          chosenAttachmentId = registered.attachment.id;
        } else {
          const limit = isImagePick ? '5 MB' : '8 MB';
          const message =
            registered.errorCode === 'ATT_TOO_LARGE'
              ? t('chat.attachTooLarge', { name: picked.file.name, limit })
              : registered.errorCode === 'ATT_TYPE_BLOCKED'
                ? t('chat.attachTypeBlocked', { name: picked.file.name })
                : registered.errorCode === 'ATT_NAME_INVALID'
                  ? t('error.ATT_NAME_INVALID')
                  : t('error.ATT_FILE_INVALID');
          toast.push({ message, tone: 'danger' });
          return;
        }
      } catch {
        toast.push({ message: t('error.ATT_FILE_INVALID'), tone: 'danger' });
        return;
      }
    }
    const taskId = store.sendPrompt(text, payload.agentId, undefined, {
      ...(payload.attachments.length > 0 ? { attachments: payload.attachments } : {}),
      ...(localAttachment ? { localAttachment } : {}),
    });
    if (!taskId && chosenAttachmentId) store.dropLocalAttachment(chosenAttachmentId);
    setValue('');
  };

  const stop = () => {
    if (sessionId) store.stopGeneration(sessionId);
  };

  const busy = planning;

  const requestRunShortcut = (shortcut: Shortcut) => {
    if (extractPlaceholders(shortcut.prompt).length > 0) setFillShortcut(shortcut);
    else store.runShortcut(shortcut.id);
  };

  const openShortcutManager = () => {
    setShortcutDraft(null);
    setShortcutOpen(true);
  };

  const shortcutBar = (
    <div className="shortcut-bar" role="group" aria-label={t('chat.shortcut.bar')}>
      <span className="shortcut-bar__label">
        <Icon name="i-zap" size={11} />
        {t('chat.shortcut.bar')}
      </span>
      <div className="shortcut-bar__list">
        {shortcuts.map((shortcut) => (
          <button
            key={shortcut.id}
            type="button"
            className="shortcut-chip"
            title={shortcut.prompt}
            onClick={() => requestRunShortcut(shortcut)}
          >
            {shortcut.name}
          </button>
        ))}
        <button type="button" className="shortcut-chip shortcut-chip--manage" onClick={openShortcutManager}>
          <Icon name="i-plus" size={11} />
          {t('chat.shortcut.manage')}
        </button>
      </div>
    </div>
  );

  const runExport = async () => {
    const result = await exportSession(store, sessionId ?? null);
    if (result.ok) {
      toast.push({
        message: result.path ? t('chat.export.saved', { path: result.path }) : t('chat.export.done', { file: result.file ?? '' }),
        tone: 'success',
      });
    } else if (result.canceled) {
      toast.push({ message: t('chat.export.canceled'), tone: 'neutral' });
    } else {
      toast.push({ message: t('chat.export.failed'), tone: 'danger' });
    }
  };

  return (
    <div className={`chat${empty ? ' chat--empty' : ''}`}>
      <div className="chat__scroll" ref={scrollRef} onScroll={onScroll}>
        {empty ? (
          <div className="welcome">
            <span className="welcome__mark" aria-hidden>
              <ShellMark size={26} />
            </span>
            <h1 className="welcome__title">{t('chat.greeting')}</h1>
            <p className="welcome__sub">{t('chat.emptyHistoryDesc')}</p>

            <div className="welcome__tiny">
              <Icon name={store.modelAvailable() ? 'i-sparkle' : 'i-cpu'} size={12} />
              <span>
                {store.modelAvailable()
                  ? `${t('chat.plannerLabel')}: ${store.modelLabel()}`
                  : t('chat.tinyNotice')}
              </span>
              <button type="button" onClick={() => store.navigate('settings')}>
                {store.modelAvailable() ? t('nav.settings') : t('chat.tinyNoticeCta')}
              </button>
            </div>

            <div className="welcome__modes" role="group" aria-label={t('chat.anchorWork')}>
              {INTENTS.filter((intent) => SUGGESTIONS.includes(intent.id)).map((intent) => (
                <button
                  key={intent.id}
                  type="button"
                  className="mode-chip"
                  onClick={() => {
                    store.sendPrompt(t(intent.suggestionKey ?? intent.titleKey));
                  }}
                >
                  <Icon name={MODE_ICONS[intent.id] ?? 'i-sparkle'} size={13} />
                  <span>{t(intent.titleKey)}</span>
                </button>
              ))}
            </div>

            <div className="welcome__composer">
              {shortcutBar}
              <Composer value={value} onChange={setValue} onSubmit={submit} onStop={stop} busy={busy} />
            </div>

            <div className="suggestions suggestions--anchors">
              <span className="suggestions__label">{t('chat.anchorAsk')}</span>
              {EXPLORE.map((item) => (
                <Chip key={item.prompt} icon={item.icon} onClick={() => store.sendPrompt(item.prompt)}>
                  {t(item.labelKey)}
                </Chip>
              ))}
            </div>

            <p className="chat__foot" style={{ padding: 0 }}>
              {t('chat.honestFooter')}
            </p>
          </div>
        ) : (
          <div className="chat__col">
            <MessageThread
              sessionId={sessionId ?? ''}
              onEdit={(text) => setValue(text)}
              onSaveShortcut={(text) => {
                setShortcutDraft({ name: suggestShortcutName(text), prompt: text });
                setShortcutOpen(true);
              }}
            />
          </div>
        )}
      </div>

      {!empty && !pinned ? (
        <button type="button" className="scroll-latest" onClick={jumpToLatest}>
          <Icon name="i-chevron-down" size={13} />
          {t('chat.jumpToLatest')}
        </button>
      ) : null}

      {!empty ? (
        <div className="chat__composeWrap">
          <div className="chat__col">
            {shortcutBar}
            <Composer value={value} onChange={setValue} onSubmit={submit} onStop={stop} busy={busy} />
          </div>
          <div className="chat__foot">
            <span>{t('chat.honestFooter')}</span>
            <span className="row" style={{ gap: 10 }}>
              <button type="button" className="chat__export" onClick={() => void runExport()}>
                <Icon name="i-download" size={11} />
                {t('chat.export.button')}
              </button>
              <span className="row" style={{ gap: 6 }}>
                <Icon name={store.modelAvailable() ? 'i-sparkle' : 'i-cpu'} size={11} />
                {store.modelAvailable() ? `${t('chat.plannerLabel')}: ${store.modelLabel()}` : t('chat.tinyNotice')}
              </span>
            </span>
          </div>
        </div>
      ) : null}

      <ShortcutManager
        open={shortcutOpen}
        defaultName={shortcutDraft?.name ?? ''}
        defaultPrompt={shortcutDraft?.prompt ?? value}
        onRun={requestRunShortcut}
        onClose={() => {
          setShortcutOpen(false);
          setShortcutDraft(null);
        }}
      />
      <ShortcutFillDialog
        shortcut={fillShortcut}
        onRun={(shortcut, values) => {
          store.runShortcut(shortcut.id, values);
        }}
        onClose={() => setFillShortcut(null)}
      />
      <ChatDrawer />
    </div>
  );
}
