/**
 * Connector catalogue for the OAuth wizard (§6.10).
 *
 * The scope strings are the ones the store records on the credential; the keys
 * next to them are the plain-language explanation shown in the wizard, because a
 * user consenting to "gmail.modify" deserves to know it can label and archive
 * mail — not just see the machine name.
 */
import type { ConnectorService } from '../../core/types';
import type { IconId } from '../../design/Icon';

/** The four services the wizard can connect (filesystem/local are not OAuth). */
export type WizardService = 'github' | 'gitea' | 'gmail' | 'notion' | 'qq';

export interface ScopeSpec {
  /** Scope id recorded on the credential and sent to the provider. */
  id: string;
  /** Description key understood by a non-engineer. */
  labelKey: string;
}

export interface ServiceSpec {
  id: WizardService;
  service: ConnectorService;
  icon: IconId;
  nameKey: string;
  hintKey: string;
  /** Gitea is self-hosted, so the wizard must collect a validated base URL. */
  needsBaseUrl: boolean;
  /** Shown verbatim in the table; mirrors what the store records. */
  credentialType: string;
  defaultName: string;
  scopes: ScopeSpec[];
}

export const WIZARD_SERVICES: ServiceSpec[] = [
  {
    id: 'github',
    service: 'github',
    icon: 'i-gitpr',
    nameKey: 'cred.service.github',
    hintKey: 'cred.service.githubHint',
    needsBaseUrl: false,
    credentialType: 'Personal access token (GitHub)',
    defaultName: 'GitHub · acme',
    scopes: [
      { id: 'read:repo', labelKey: 'cred.scope.readRepo' },
      { id: 'write:pr', labelKey: 'cred.scope.writePr' },
      { id: 'write:issues', labelKey: 'cred.scope.writeIssues' },
    ],
  },
  {
    id: 'gitea',
    service: 'gitea',
    icon: 'i-server',
    nameKey: 'cred.service.gitea',
    hintKey: 'cred.service.giteaHint',
    needsBaseUrl: true,
    credentialType: 'Personal access token (self-hosted)',
    defaultName: 'Gitea · self-hosted',
    scopes: [
      { id: 'read:repo', labelKey: 'cred.scope.readRepo' },
      { id: 'write:issue', labelKey: 'cred.scope.writeIssue' },
    ],
  },
  {
    id: 'qq',
    service: 'qq',
    icon: 'i-chat',
    nameKey: 'cred.service.qq',
    hintKey: 'cred.service.qqHint',
    needsBaseUrl: true,
    credentialType: 'OneBot 11 HTTP gateway (QQ)',
    defaultName: 'QQ · OneBot',
    scopes: [{ id: 'qq:send', labelKey: 'cred.scope.qqSend' }],
  },
  {
    id: 'gmail',
    service: 'gmail',
    icon: 'i-mail',
    nameKey: 'cred.service.gmail',
    hintKey: 'cred.service.gmailHint',
    needsBaseUrl: false,
    credentialType: 'Gmail API + OAuth 2.0',
    defaultName: 'Gmail · me@acme.com',
    scopes: [
      { id: 'gmail.readonly', labelKey: 'cred.scope.gmailReadonly' },
      { id: 'gmail.modify', labelKey: 'cred.scope.gmailModify' },
      { id: 'gmail.compose', labelKey: 'cred.scope.gmailCompose' },
    ],
  },
  {
    id: 'notion',
    service: 'notion',
    icon: 'i-file',
    nameKey: 'cred.service.notion',
    hintKey: 'cred.service.notionHint',
    needsBaseUrl: false,
    credentialType: 'Notion integration token',
    defaultName: 'Notion · Engineering',
    scopes: [
      { id: 'read_content', labelKey: 'cred.scope.readContent' },
      { id: 'insert_content', labelKey: 'cred.scope.insertContent' },
    ],
  },
];

export function specForService(service: ConnectorService): ServiceSpec | undefined {
  return WIZARD_SERVICES.find((spec) => spec.service === service);
}

/**
 * Human label key for a scope id. Scopes can arrive from an existing credential
 * (or survive a tighten), so an unknown id falls back to the raw scope instead of
 * rendering an i18n key.
 */
const SCOPE_LABEL_KEYS: Record<string, string> = {
  'read:repo': 'cred.scope.readRepo',
  'write:pr': 'cred.scope.writePr',
  'write:issues': 'cred.scope.writeIssues',
  'write:issue': 'cred.scope.writeIssue',
  'gmail.readonly': 'cred.scope.gmailReadonly',
  'gmail.modify': 'cred.scope.gmailModify',
  'gmail.compose': 'cred.scope.gmailCompose',
  read_content: 'cred.scope.readContent',
  insert_content: 'cred.scope.insertContent',
};

export function scopeLabelKey(scope: string): string | null {
  return SCOPE_LABEL_KEYS[scope] ?? null;
}

/** SSRF verdict codes get their own explanatory copy in the wizard. */
export const SSRF_MESSAGE_KEYS: Record<string, string> = {
  SSRF_PROTOCOL: 'cred.ssrf.protocol',
  SSRF_CREDENTIALS_IN_URL: 'cred.ssrf.credentialsInUrl',
  SSRF_INVALID_HOST: 'cred.ssrf.invalidHost',
  SSRF_METADATA_ENDPOINT: 'cred.ssrf.metadataEndpoint',
  SSRF_BAD_PORT: 'cred.ssrf.badPort',
  SSRF_PRIVATE_ADDRESS: 'cred.ssrf.privateAddress',
};
