/**
 * Replay player (§7.6 / §6.7).
 *
 * A replay is deliberately *only* the audit log: the player steps through the
 * recorded events and shows their masked params. Screenshot replay is a
 * separate, off-by-default switch, and this build never records frames — the
 * note in the UI says so instead of implying more than the product does.
 */
import { useEffect, useMemo, useState } from 'react';
import { seedLabel } from '../../core/i18n/seed';
import { Badge, Button, EmptyState, IconButton } from '../../design/ui';
import { useI18n, useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
import type { AuditEvent, Task } from '../../core/types';
import { maskedJson, resultTone } from '../tasks/shared';
import '../tasks/strings';
import '../tasks/tasks.css';
import './observability.css';

export function ReplayPlayer({ task, events }: { task: Task; events: readonly AuditEvent[] }) {
  const t = useT();
  const { formatDate } = useI18n();
  const store = useStore();
  const captureOn = useAppState((state) => state.settings.perception.screenshotReplay);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);

  const ordered = useMemo(() => [...events].sort((a, b) => a.seq - b.seq), [events]);
  const total = ordered.length;
  const safeIndex = Math.min(index, Math.max(0, total - 1));

  // Selecting another event must not inherit the previous task's position.
  useEffect(() => {
    setIndex(0);
    setPlaying(false);
  }, [task.id]);

  useEffect(() => {
    if (!playing || total === 0) return;
    const handle = window.setInterval(() => {
      setIndex((prev) => (prev >= total - 1 ? prev : prev + 1));
    }, 1100);
    return () => window.clearInterval(handle);
  }, [playing, total]);

  useEffect(() => {
    if (playing && total > 0 && safeIndex >= total - 1) setPlaying(false);
  }, [playing, safeIndex, total]);

  const current = ordered[safeIndex];

  if (!current) {
    return <EmptyState icon="i-history" title={t('obs.replay.empty.title')} description={t('obs.replay.empty.desc')} />;
  }

  return (
    <div className="replay">
      <div className="obs-paneHead">
        <div>
          <h2 className="task-section__title">{t('obs.replay.title')}</h2>
          <p className="task-section__desc">{t('obs.replay.desc')}</p>
        </div>
      </div>
      <div className="replay__note">
        <Badge tone="neutral">
          <span className="fs-tag">{t('obs.replay.note')}</span>
        </Badge>
        <span className="fs-xs subtle truncate">{seedLabel(task.title, t)}</span>
        <span className="fs-xs subtle">{captureOn ? t('obs.replay.captureOn') : t('obs.replay.captureOff')}</span>
      </div>

      <div className="replay__bar">
        <IconButton
          icon="i-chevron-left"
          label={t('obs.replay.prev')}
          size="sm"
          onClick={() => {
            setPlaying(false);
            setIndex(Math.max(0, safeIndex - 1));
          }}
          disabled={safeIndex === 0}
        />
        <Button
          variant="secondary"
          size="sm"
          icon={playing ? 'i-pause' : 'i-chevron-right'}
          onClick={() => {
            if (safeIndex >= total - 1) setIndex(0);
            setPlaying((prev) => !prev);
          }}
        >
          {playing ? t('obs.replay.pause') : t('obs.replay.play')}
        </Button>
        <IconButton
          icon="i-chevron-right"
          label={t('obs.replay.next')}
          size="sm"
          onClick={() => {
            setPlaying(false);
            setIndex(Math.min(total - 1, safeIndex + 1));
          }}
          disabled={safeIndex >= total - 1}
        />
        <div className="replay__scrub">
          <input
            className="replay__range"
            type="range"
            min={0}
            max={Math.max(0, total - 1)}
            step={1}
            value={safeIndex}
            aria-label={t('obs.replay.scrub')}
            onChange={(event) => {
              setPlaying(false);
              setIndex(Number(event.target.value));
            }}
          />
          <div className="replay__ticks" aria-hidden>
            {ordered.map((event, position) => (
              <span
                key={event.id}
                className={`replay__tick${position <= safeIndex ? ' replay__tick--played' : ''}${
                  position === safeIndex ? ' replay__tick--current' : ''
                }`}
              />
            ))}
          </div>
        </div>
        <span className="fs-xs subtle tabular nowrap">
          {t('obs.replay.position', { n: safeIndex + 1, total })}
        </span>
      </div>

      <div className="replay__detail">
        <div className="replay__detailHead">
          <span className="fs-xs subtle fw-500">{t('obs.replay.current')}</span>
          <span className="mono subtle nowrap">#{current.seq.toString().padStart(4, '0')}</span>
          <span className="fs-xs subtle nowrap tabular">
            {formatDate(current.ts, { dateStyle: 'short', timeStyle: 'medium' })}
          </span>
          <span className="grow" />
          <Badge tone={resultTone(current.result)}>{t(`task.result.${current.result}`)}</Badge>
        </div>

        <dl className="replay__kv">
          <dt>{t('task.audit.agent')}</dt>
          <dd>{store.agent(current.agent)?.name ?? current.agent}</dd>
          <dt>{t('task.audit.action')}</dt>
          <dd className="mono">{current.action}</dd>
          <dt>{t('task.audit.resource')}</dt>
          <dd className="mono">{current.resource}</dd>
          <dt>{t('task.audit.actor')}</dt>
          <dd>{current.actor === 'you' ? t('common.you') : current.actor}</dd>
          {current.errorCode ? (
            <>
              <dt>{t('task.audit.errorCode')}</dt>
              <dd>
                <span className="mono">{current.errorCode}</span> · {t(`error.${current.errorCode}`)}
              </dd>
            </>
          ) : null}
          <dt>{t('task.audit.hash')}</dt>
          <dd className="mono truncate" title={current.hash}>
            {current.hash.slice(0, 24)}…
          </dd>
        </dl>

        <div className="replay__params">
          <span className="fs-tag subtle">{t('obs.replay.params')}</span>
          <pre className="mono step__pre">{maskedJson(current.paramsMasked)}</pre>
        </div>

        {safeIndex >= total - 1 ? <p className="fs-xs subtle mt-2">{t('obs.replay.end')}</p> : null}
      </div>
    </div>
  );
}
