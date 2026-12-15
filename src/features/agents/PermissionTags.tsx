/**
 * Permission tags — the same visual grammar on the card, in the list and in the
 * workbench, so a reviewer learns one pattern and reads it everywhere.
 *
 * Raw identifiers (`github.pr.review`) are developer output: the tag reads
 * "GitHub · Review PRs" and keeps the exact id in `title` for power users.
 * More than `max` permissions collapse into a "+n" that exposes the full list
 * both as a tooltip and as an accessible name on a focusable trigger.
 */
import { useT } from '../../core/i18n';
import { Tooltip } from '../../design/ui';
import { actionLabel, permissionParts, serviceLabel } from './agent-model';

export function PermissionTags({
  permissions,
  max = 3,
  emptyLabel = '—',
  allTooltip,
}: {
  permissions: string[];
  max?: number;
  emptyLabel?: string;
  /** When set, the "+n" overflow tooltip lists every permission (not just the
   *  hidden ones) — the compact way to keep "a tooltip listing all" on a rail
   *  where the full list would push the primary controls below the fold. */
  allTooltip?: boolean;
}) {
  const t = useT();
  if (permissions.length === 0) {
    return <span className="fs-tag subtle">{emptyLabel}</span>;
  }
  const shown = permissions.slice(0, max);
  const rest = permissions.slice(max);
  return (
    <span className="ag-perms">
      {shown.map((permission) => {
        const { service } = permissionParts(permission);
        const svcKey = `service.${service}`;
        const localizedSvc = t(svcKey);
        return (
          <span key={permission} className="ag-perm" title={permission}>
            <span className="ag-perm__svc">{localizedSvc !== svcKey ? localizedSvc : serviceLabel(service)}</span>
            <span className="ag-perm__sep" aria-hidden>
              ·
            </span>
            <span className="ag-perm__act">{actionLabel(permission, t)}</span>
          </span>
        );
      })}
      {rest.length > 0 ? (
        <Tooltip label={(allTooltip ? permissions : rest).join(' · ')}>
          <span
            className="ag-perm ag-perm--more"
            tabIndex={0}
            role="note"
            aria-label={t('agents.permissionsAll', { n: permissions.length })}
            title={rest.join(' · ')}
          >
            {t('agents.permissionsOverflow', { n: rest.length })}
          </span>
        </Tooltip>
      ) : null}
    </span>
  );
}
