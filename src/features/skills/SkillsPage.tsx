import './strings';
import './skills.css';
import { useMemo, useState } from 'react';
import type { Skill } from '../../core/types';
import { useT } from '../../core/i18n';
import { useAppState } from '../../app/store-context';
import { Alert, Button, Card, EmptyState, SearchInput, SectionHeader, Select, Skeleton } from '../../design/ui';
import { SkillCard } from './SkillCard';
import { SkillDetailModal } from './SkillDetailModal';
import { InstallDialog, type InstallStage } from './InstallDialog';
import { ImportSkillModal, PublishSkillModal } from './SkillSourceModals';
import { usePageLoad } from './page-load';
import { localizeSkill } from './builtin';
import { categoryKey, matchesQuery, sortSkills, type SkillSort } from './skill-utils';

interface InstallTarget {
  id: string;
  stage: InstallStage;
}

export default function SkillsPage() {
  const t = useT();
  const skills = useAppState((state) => state.skills);
  const load = usePageLoad(() =>
    skills.every(
      (skill) => typeof skill.id === 'string' && skill.id.length > 0 && typeof skill.name === 'string' && Array.isArray(skill.permissions) && Array.isArray(skill.versions),
    ),
  );

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [sort, setSort] = useState<SkillSort>('rating');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [installTarget, setInstallTarget] = useState<InstallTarget | null>(null);
  const [sourceModal, setSourceModal] = useState<'import' | 'publish' | null>(null);

  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const skill of skills) seen.add(skill.category);
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [skills]);

  const visible = useMemo(() => {
    const filtered = skills.filter((skill) => {
      if (category !== 'all' && skill.category !== category) return false;
      const copy = localizeSkill(skill, t);
      const localized = [copy.name, copy.developer, copy.description, ...copy.capabilities, t(categoryKey(skill.category))];
      return matchesQuery(skill, query, localized);
    });
    return sortSkills(filtered, sort);
  }, [skills, category, query, sort, t]);

  const detailSkill = detailId ? skills.find((skill) => skill.id === detailId) ?? null : null;
  const installSkill = installTarget ? skills.find((skill) => skill.id === installTarget.id) ?? null : null;

  const openInstall = (skill: Skill, stage: InstallStage) => {
    setDetailId(null);
    setInstallTarget({ id: skill.id, stage });
  };

  const header = (
    <SectionHeader title={t('skills.title')} description={t('skills.subtitle')} level={1} />
  );

  if (load.phase === 'loading') {
    return (
      <div className="page">
        {header}
        <div className="grid-cards" role="status" aria-busy="true" aria-label={t('skills.loading')}>
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <Card key={index} padded>
              <div className="row row-gap-3">
                <Skeleton width={40} height={40} style={{ borderRadius: 'var(--r-sm)' }} />
                <div className="grow stack" style={{ gap: 6 }}>
                  <Skeleton width="60%" height={14} />
                  <Skeleton width="40%" height={10} />
                </div>
              </div>
              <div className="mt-3 stack" style={{ gap: 6 }}>
                <Skeleton height={10} />
                <Skeleton width="80%" height={10} />
              </div>
              <div className="mt-4">
                <Skeleton width={96} height={28} style={{ borderRadius: 'var(--r-btn)' }} />
              </div>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  if (load.phase === 'error') {
    return (
      <div className="page">
        {header}
        <Alert
          tone="danger"
          title={t('skills.errorTitle')}
          action={
            <Button variant="secondary" icon="i-refresh" onClick={load.retry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('skills.errorDesc')}
        </Alert>
      </div>
    );
  }

  return (
    <div className="page">
      {header}

      <div className="skills-toolbar">
        <div className="skills-toolbar__filters">
          <div className="skills-toolbar__search">
            <SearchInput
              value={query}
              onChange={setQuery}
              ariaLabel={t('skills.search')}
              placeholder={t('skills.searchPlaceholder')}
            />
          </div>
          <label className="skills-toolbar__field">
            <span className="skills-toolbar__label">{t('skills.category')}</span>
            <Select value={category} onChange={(event) => setCategory(event.target.value)} aria-label={t('skills.category')}>
              <option value="all">{t('skills.categoryAll')}</option>
              {categories.map((value) => (
                <option key={value} value={value}>
                  {t(categoryKey(value))}
                </option>
              ))}
            </Select>
          </label>
          <label className="skills-toolbar__field">
            <span className="skills-toolbar__label">{t('skills.sort')}</span>
            <Select
              value={sort}
              onChange={(event) => setSort(event.target.value as SkillSort)}
              aria-label={t('skills.sort')}
            >
              <option value="rating">{t('skills.sortRating')}</option>
              <option value="installs">{t('skills.sortInstalls')}</option>
              <option value="newest">{t('skills.sortNewest')}</option>
            </Select>
          </label>
        </div>
        <div className="skills-toolbar__actions">
          <Button variant="secondary" icon="i-upload" onClick={() => setSourceModal('import')}>
            {t('skills.import')}
          </Button>
          <Button variant="secondary" icon="i-globe" onClick={() => setSourceModal('publish')}>
            {t('skills.publish')}
          </Button>
        </div>
      </div>

      <div className="skills-count between">
        <span className="fs-sm muted">
          {t('skills.filteredResult', { shown: visible.length, total: skills.length })}
        </span>
        <span className="fs-sm subtle tabular">
          {t('skills.installedCount', { count: skills.filter((skill) => skill.installed).length })}
        </span>
      </div>

      {skills.length === 0 ? (
        <EmptyState
          icon="i-package"
          title={t('skills.catalogEmptyTitle')}
          description={t('skills.catalogEmptyDesc')}
          action={
            <Button variant="secondary" icon="i-upload" onClick={() => setSourceModal('import')}>
              {t('skills.import')}
            </Button>
          }
        />
      ) : visible.length === 0 ? (
        <EmptyState
          icon="i-search"
          title={t('skills.emptyTitle')}
          description={t('skills.emptyDesc')}
          action={
            <Button
              variant="secondary"
              icon="i-refresh"
              onClick={() => {
                setQuery('');
                setCategory('all');
              }}
            >
              {t('skills.clearFilters')}
            </Button>
          }
        />
      ) : (
        <div className="grid-cards">
          {visible.map((skill) => (
            <SkillCard
              key={skill.id}
              skill={skill}
              onOpen={() => setDetailId(skill.id)}
              onInstall={() => openInstall(skill, 'consent')}
              onReviewPermissions={() => openInstall(skill, 'second')}
            />
          ))}
        </div>
      )}

      <div className="skills-footnote fs-xs subtle">
        {t('skills.permissionsIntro')}
      </div>

      {detailSkill ? (
        <SkillDetailModal
          skill={detailSkill}
          open
          onClose={() => setDetailId(null)}
          onInstall={() => openInstall(detailSkill, 'consent')}
          onReviewPermissions={() => openInstall(detailSkill, 'second')}
        />
      ) : null}

      <InstallDialog
        skill={installSkill}
        open={installSkill !== null}
        initialStage={installTarget?.stage ?? 'consent'}
        onClose={() => setInstallTarget(null)}
      />

      <ImportSkillModal open={sourceModal === 'import'} onClose={() => setSourceModal(null)} />
      <PublishSkillModal open={sourceModal === 'publish'} onClose={() => setSourceModal(null)} />
    </div>
  );
}
