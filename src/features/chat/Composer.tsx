import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../../core/i18n';
import { Avatar, Button, IconButton, Tooltip } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { DEFAULT_ATTACHMENT_LIMITS, validateAttachments, type AttachmentIssue } from '../../core/policy/attachments';
import { useAppState, useStore } from '../../app/store-context';
import type { Attachment } from '../../core/types';
import { routeMessage } from '../../core/chat/router';
import { localizeSkillById } from '../skills/builtin';

export interface ComposerSubmit {
  text: string;
  agentId?: string;
  attachments: Attachment[];
  /** The original File objects for the attachments above (never persisted). */
  files?: { id: string; file: File }[];
}

/* ------------------------------------------------------------- voice types */
/**
 * The Web Speech API is not in TypeScript's DOM lib in every target we build for, and it
 * is not available in every Chromium shell (it needs the platform speech service). The
 * local shape is enough for us: start, stop, results and errors.
 */
interface SpeechResultLike {
  readonly isFinal: boolean;
  readonly 0: { readonly transcript: string };
  readonly length: number;
}
interface SpeechEventLike {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [index: number]: SpeechResultLike };
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechEventLike) => void) | null;
  onerror: ((event: { readonly error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function speechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  if (typeof window === 'undefined') return undefined;
  const scope = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

/** The `@token` that is being typed right before the caret, if any. */
function mentionAt(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const match = /(^|[\s(])@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[2] ?? '';
  return { start: before.length - query.length - 1, query };
}

export function Composer({
  value,
  onChange,
  onSubmit,
  onStop,
  busy,
  compact,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (payload: ComposerSubmit) => void;
  onStop: () => void;
  busy: boolean;
  compact?: boolean;
  placeholder?: string;
}) {
  const store = useStore();
  const t = useT();
  const locale = useAppState((state) => state.settings.locale);
  const agents = useAppState((state) => state.agents);
  const skills = useAppState((state) => state.skills);
  const sessionAgent = useAppState((state) => state.ui.agentBySession[state.ui.selectedSessionId ?? ''] ?? 'auto');
  const [permission, setPermission] = useState<{
    text: string;
    chosenId: string;
    missing: string[];
    alternative?: { id: string; name: string };
  } | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [recording, setRecording] = useState(false);
  /** Text being typed after `@`; `null` means the employee picker is closed. */
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  /** Where the caret was when the popup opened, so picking replaces the right token. */
  const [mentionIndex, setMentionIndex] = useState(0);
  const [agentId, setAgentId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [interim, setInterim] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /** Raw File objects keyed by attachment id; read only at send time for connector sends. */
  const filesRef = useRef<Map<string, File>>(new Map());
  const anchorRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  /** Voice text is inserted at the caret that existed when recording started. */
  const voiceBaseRef = useRef<{ value: string; caret: number } | null>(null);
  const voiceTextRef = useRef('');
  const [box, setBox] = useState<{ left: number; top: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.min(190, node.scrollHeight)}px`;
  }, [value]);

  // The picker is positioned above the composer and exactly as wide as it, so it reads as
  // part of the input rather than a floating menu somewhere else on screen.
  useLayoutEffect(() => {
    if (mentionQuery === null) {
      setBox(null);
      return;
    }
    const measure = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      setBox({ left: rect.left, width: rect.width, top: Math.max(12, rect.top - 8) });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [mentionQuery]);

  const assigned = agentId ? agents.find((agent) => agent.id === agentId) : undefined;

  const skillName = (id: string): string => localizeSkillById(id, skills, t);

  /** What this employee actually does, derived from its own configuration. */
  /** Localized role, falling back to the plain role when the key has no string yet. */
  const roleLabel = (agent: (typeof agents)[number]): string => {
    const localized = t(agent.roleKey);
    return localized && localized !== agent.roleKey ? localized : agent.role;
  };

  const agentSummary = (agent: (typeof agents)[number]): string => {
    const skillsText = agent.skills.slice(0, 3).map(skillName).join(' · ');
    const role = roleLabel(agent);
    return skillsText ? `${role} · ${skillsText}` : role;
  };

  const filteredAgents = useMemo(() => {
    const query = (mentionQuery ?? '').trim().toLowerCase();
    const pool = agents.filter((agent) => agent.status !== 'disabled' && agent.status !== 'offline');
    const matches = query.length === 0
      ? pool
      : pool.filter((agent) =>
          [agent.name, agent.role, roleLabel(agent), agentSummary(agent)]
            .join(' ')
            .toLowerCase()
            .includes(query),
        );
    return matches.slice(0, 8);
    // agentSummary closes over `t` and `skills`; both are in the deps below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, mentionQuery, skills, locale]);

  const report = (issues: AttachmentIssue[]) => {
    const first = issues[0];
    if (!first) return;
    const messages: Record<string, string> = {
      ATT_TOO_MANY: t('chat.attachTooMany', { n: DEFAULT_ATTACHMENT_LIMITS.maxFiles }),
      ATT_TOO_LARGE: t('chat.attachTooLarge', {
        name: first.fileName ?? '',
        limit: `${Math.round(DEFAULT_ATTACHMENT_LIMITS.maxFileBytes / 1024 / 1024)} MB`,
      }),
      ATT_TOTAL_TOO_LARGE: t('error.ATT_TOTAL_TOO_LARGE'),
      ATT_TYPE_BLOCKED: t('chat.attachTypeBlocked', { name: first.fileName ?? '' }),
      ATT_NAME_INVALID: t('error.ATT_NAME_INVALID'),
      ATT_ZIP_BOMB: t('error.ATT_ZIP_BOMB'),
    };
    setError(messages[first.code] ?? t('common.error'));
  };

  const addFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const incoming: Attachment[] = Array.from(files).map((file) => ({
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      mime: file.type || 'application/octet-stream',
      size: file.size,
    }));
    const next = [...attachments, ...incoming];
    const issues = validateAttachments(next);
    if (issues.length > 0) {
      report(issues);
      return;
    }
    Array.from(files).forEach((file, index) => {
      const attachment = incoming[index];
      if (attachment) filesRef.current.set(attachment.id, file);
    });
    setError(null);
    setAttachments(next);
  };

  /* ------------------------------------------------------------------ voice */

  const stopVoice = () => {
    recognitionRef.current?.stop();
    setInterim('');
  };

  const startVoice = () => {
    const Ctor = speechRecognitionCtor();
    const node = textareaRef.current;
    if (node) voiceBaseRef.current = { value, caret: node.selectionStart ?? value.length };
    if (!Ctor) {
      // Honest failure: the runtime has no speech service, so saying "recording…" would be
      // a lie. Say what happened instead.
      setError(t('chat.voiceUnavailable'));
      return;
    }
    const recognition = new Ctor();
    recognition.lang = locale === 'zh' ? 'zh-CN' : 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;
    voiceTextRef.current = '';
    setInterim('');
    setError(null);

    recognition.onresult = (event) => {
      let finals = '';
      let partial = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result) continue;
        const text = result[0]?.transcript ?? '';
        if (result.isFinal) finals += text;
        else partial += text;
      }
      if (finals) {
        voiceTextRef.current = `${voiceTextRef.current}${finals}`;
        const base = voiceBaseRef.current ?? { value, caret: value.length };
        const transcript = voiceTextRef.current;
        const next = `${base.value.slice(0, base.caret)}${transcript}${base.value.slice(base.caret)}`;
        onChange(next);
        if (node) voiceBaseRef.current = { value: next, caret: base.caret + transcript.length };
      }
      setInterim(partial);
    };
    recognition.onerror = (event) => {
      const code = event?.error ?? '';
      const message =
        code === 'not-allowed' || code === 'service-not-allowed'
          ? t('chat.voiceErrorPermission')
          : code === 'no-speech'
            ? t('chat.voiceErrorNoSpeech')
            : code === 'network'
              ? t('chat.voiceErrorNetwork')
              : t('chat.voiceErrorGeneric');
      setError(message);
      setRecording(false);
      setInterim('');
      recognitionRef.current = null;
    };
    recognition.onend = () => {
      setRecording(false);
      setInterim('');
      recognitionRef.current = null;
    };
    try {
      recognition.start();
      recognitionRef.current = recognition;
      setRecording(true);
      if (!store.state.settings.perception.voice) {
        store.setSettings({ perception: { ...store.state.settings.perception, voice: true } });
      }
    } catch {
      setError(t('chat.voiceErrorGeneric'));
    }
  };

  useEffect(
    () => () => {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    },
    [],
  );

  const agentName = (id: string): string => agents.find((agent) => agent.id === id)?.name ?? id;

  /** Actually send. `chosenAgent` is resolved by the caller unless the user picked one. */
  const finishSend = (text: string, chosenAgent: string | undefined) => {
    stopVoice();
    const files = attachments
      .map((attachment) => ({ id: attachment.id, file: filesRef.current.get(attachment.id) }))
      .filter((entry): entry is { id: string; file: File } => Boolean(entry.file));
    onSubmit({ text: text || t('chat.attach'), agentId: chosenAgent, attachments, ...(files.length > 0 ? { files } : {}) });
    filesRef.current.clear();
    setAttachments([]);
    setAgentId(undefined);
    setError(null);
    setMentionQuery(null);
    setPermission(null);
  };

  const submit = () => {
    const text = value.trim();
    if (!text && attachments.length === 0) return;
    const effective = agentId ?? (sessionAgent !== 'auto' ? sessionAgent : store.autoAgentFor(text));
    // Only a work order has permissions to check; chat answers ignore the executor. A
    // missing grant is surfaced here so it can be fixed with one click instead of a
    // blocked card after planning.
    if (text.length > 0 && routeMessage(text).kind === 'task') {
      const access = store.agentAccessFor(text, effective);
      if (!access.ok) {
        setPermission({ text, chosenId: effective, missing: access.missing, ...(access.alternative ? { alternative: access.alternative } : {}) });
        return;
      }
    }
    finishSend(text, effective);
  };

  const sendFor = (text: string, chosenId: string) => {
    finishSend(text, chosenId);
  };

  const pickAgent = (id: string) => {
    const agent = agents.find((entry) => entry.id === id);
    if (!agent) return;
    if (agent.status === 'offline' || agent.status === 'disabled') {
      setError(t('chat.agentOffline'));
      setMentionQuery(null);
      return;
    }
    if (agent.status === 'paused') {
      store.resumeAgent(agent.id);
    }
    setAgentId(agent.id);
    store.setSessionAgent(agent.id);
    setMentionQuery(null);
    setError(null);
    const node = textareaRef.current;
    const caret = node?.selectionStart ?? value.length;
    const token = mentionAt(value, caret);
    let next: string;
    let nextCaret: number;
    if (token) {
      const inserted = `@${agent.name} `;
      next = `${value.slice(0, token.start)}${inserted}${value.slice(caret)}`;
      nextCaret = token.start + inserted.length;
    } else {
      const inserted = value.length > 0 && !/\s$/.test(value) ? ` @${agent.name} ` : `@${agent.name} `;
      next = `${value}${inserted}`;
      nextCaret = next.length;
    }
    onChange(next);
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(nextCaret, nextCaret);
    });
  };

  useEffect(() => {
    if (mentionQuery === null) return;
    const close = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setMentionQuery(null);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [mentionQuery]);

  const onTextareaChange = (next: string) => {
    onChange(next);
    const caret = textareaRef.current?.selectionStart ?? next.length;
    const token = mentionAt(next, caret);
    if (token) {
      setMentionQuery(token.query);
      setMentionIndex(0);
    } else if (mentionQuery !== null) {
      setMentionQuery(null);
    }
    if (error) setError(null);
  };

  return (
    <div className="composer" ref={anchorRef}>
      {attachments.length > 0 ? (
        <div className="composer__attachments">
          {attachments.map((attachment) => (
            <span className="attachment" key={attachment.id}>
              <Icon name={attachment.mime.startsWith('image/') ? 'i-image' : 'i-file'} size={12} />
              <span className="truncate">{attachment.name}</span>
              <button
                type="button"
                aria-label={t('chat.removeAttachment')}
                onClick={() => {
                  filesRef.current.delete(attachment.id);
                  setAttachments((current) => current.filter((entry) => entry.id !== attachment.id));
                }}
              >
                <Icon name="i-x" size={11} />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {assigned ? (
        <div className="composer__attachments">
          <span className="attachment" style={{ paddingLeft: 6 }}>
            <Avatar name={assigned.name} size={18} />
            <span className="truncate">{t('chat.agentPicked', { agent: assigned.name })}</span>
            <button type="button" aria-label={t('common.remove')} onClick={() => setAgentId(undefined)}>
              <Icon name="i-x" size={11} />
            </button>
          </span>
        </div>
      ) : null}

      {permission ? (
        <div className="composer__permission" role="alert">
          <span>
            {permission.alternative
              ? t('chat.executor.missing', {
                  agent: agentName(permission.chosenId),
                  missing: permission.missing.join(', '),
                  alt: permission.alternative.name,
                })
              : t('chat.executor.noAlternative', { agent: agentName(permission.chosenId) })}
          </span>
          <div className="composer__permissionButtons">
            {permission.alternative ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  store.setSessionAgent(permission.alternative!.id);
                  sendFor(permission.text, permission.alternative!.id);
                }}
              >
                {t('chat.executor.switchSend', { alt: permission.alternative.name })}
              </Button>
            ) : null}
            <Button variant="secondary" size="sm" onClick={() => sendFor(permission.text, permission.chosenId)}>
              {t('chat.executor.sendAnyway', { agent: agentName(permission.chosenId) })}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setPermission(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      ) : null}

      {!compact ? (
        <div className="composer__executor">
          <span className="composer__executorLabel">{t('chat.executor.label')}</span>
          <select
            aria-label={t('chat.executor.label')}
            value={agentId ?? (sessionAgent === 'auto' ? 'auto' : sessionAgent)}
            onChange={(event) => {
              const next = event.target.value;
              store.setSessionAgent(next);
              setAgentId(next === 'auto' ? undefined : next);
            }}
          >
            <option value="auto">{t('chat.executor.auto')}</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name} · {roleLabel(agent)}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <textarea
        ref={textareaRef}
        className="composer__input"
        rows={compact ? 1 : 2}
        value={value}
        placeholder={placeholder ?? t('chat.placeholder')}
        aria-label={t('chat.placeholder')}
        onChange={(event) => onTextareaChange(event.target.value)}
        onKeyDown={(event) => {
          if (mentionQuery !== null) {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setMentionIndex((current) => (filteredAgents.length === 0 ? 0 : (current + 1) % filteredAgents.length));
              return;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setMentionIndex((current) =>
                filteredAgents.length === 0 ? 0 : (current - 1 + filteredAgents.length) % filteredAgents.length,
              );
              return;
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault();
              const agent = filteredAgents[mentionIndex] ?? filteredAgents[0];
              if (agent) pickAgent(agent.id);
              return;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              setMentionQuery(null);
              return;
            }
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
        }}
      />

      {recording ? (
        <div className="recording" role="status">
          <span className="recording__dot" aria-hidden />
          {interim ? <span className="truncate">{interim}</span> : t('chat.voiceRecording')}
          <button type="button" className="btn btn--ghost btn--sm" onClick={stopVoice}>
            {t('common.stop')}
          </button>
        </div>
      ) : null}

      <div className="composer__row">
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = '';
          }}
        />
        <Tooltip label={t('chat.attachHint')} side="top">
          <IconButton icon="i-paperclip" label={t('chat.attach')} size="sm" onClick={() => fileRef.current?.click()} />
        </Tooltip>
        <Tooltip label={t('chat.screenshotUnavailable')} side="top">
          {/* Honest: there is no capture implementation yet, so the button says so and is
              disabled instead of fabricating an attachment and claiming success. */}
          <IconButton icon="i-image" label={t('chat.screenshot')} size="sm" disabled aria-disabled="true" />
        </Tooltip>
        <Tooltip label={t('chat.voice')} side="top">
          <IconButton
            icon="i-mic"
            label={t('chat.voice')}
            size="sm"
            tone={recording ? 'active' : 'default'}
            onClick={() => {
              if (recording) stopVoice();
              else startVoice();
            }}
          />
        </Tooltip>
        <Tooltip label={t('chat.mention')} side="top">
          <IconButton
            icon="i-at"
            label={t('chat.mention')}
            size="sm"
            onClick={() => {
              if (mentionQuery !== null) {
                setMentionQuery(null);
                return;
              }
              const node = textareaRef.current;
              const caret = node?.selectionStart ?? value.length;
              setMentionQuery('');
              setMentionIndex(0);
              // Put the `@` into the text so typing continues the same token.
              if (!mentionAt(value, caret)) {
                const next = `${value.slice(0, caret)}@${value.slice(caret)}`;
                onChange(next);
                requestAnimationFrame(() => {
                  const element = textareaRef.current;
                  if (!element) return;
                  element.focus();
                  element.setSelectionRange(caret + 1, caret + 1);
                });
              }
            }}
          />
        </Tooltip>

        <span className="composer__spacer" />

        {busy ? (
          <button type="button" className="composer__stop" onClick={onStop}>
            <Icon name="i-stop" size={12} />
            {t('chat.stop')}
          </button>
        ) : (
          <button
            type="button"
            className="composer__send"
            aria-label={t('chat.send')}
            disabled={value.trim().length === 0 && attachments.length === 0}
            onClick={submit}
          >
            <Icon name="i-send" size={16} />
          </button>
        )}
      </div>

      {error ? (
        <div className="fs-tag text-3" style={{ padding: '4px 6px 0' }} role="status">
          {error}
        </div>
      ) : null}

      {mentionQuery !== null && box
        ? createPortal(
            <div
              className="mention-pop"
              role="listbox"
              aria-label={t('chat.mentionTitle')}
              style={{ left: box.left, width: box.width, bottom: Math.max(8, window.innerHeight - box.top) }}
            >
              <div className="mention-pop__title">
                <span className="fs-tag text-3">{t('chat.mentionTitle')}</span>
                <span className="fs-tag text-3">{t('chat.mentionHint')}</span>
              </div>
              {filteredAgents.map((agent, index) => (
                <button
                  key={agent.id}
                  type="button"
                  role="option"
                  aria-selected={index === mentionIndex}
                  className={`mention-item${index === mentionIndex ? ' mention-item--active' : ''}`}
                  onMouseEnter={() => setMentionIndex(index)}
                  onClick={() => pickAgent(agent.id)}
                >
                  <Avatar name={agent.name} size={26} />
                  <span className="mention-item__body">
                    <span className="mention-item__top">
                      <span className="mention-item__name">{agent.name}</span>
                      <span className="status">
                        <span
                          className={`dot dot--${agent.status === 'working' ? 'working' : agent.status === 'onDuty' ? 'duty' : agent.status === 'error' ? 'error' : agent.status === 'paused' ? 'idle' : 'idle'}`}
                          aria-hidden
                        />
                        {t(`agentStatus.${agent.status}`)}
                      </span>
                    </span>
                    <span className="mention-item__summary">{agentSummary(agent)}</span>
                  </span>
                </button>
              ))}
              {filteredAgents.length === 0 ? (
                <div className="fs-xs text-3" style={{ padding: 12 }}>
                  {t('chat.mentionEmpty')}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
