/**
 * Settings §9: models & hardware (§7.12).
 *
 * Three rules drive this section:
 *  - `signature_failed` is a red alert and the model is never loadable;
 *  - importing a local file and downloading from a user-supplied https URL are real
 *    paths that change state (SHA-256 checked when the user provides one); nothing is
 *    simulated or labelled as a fake progress;
 *  - a real model endpoint is an explicit, visible choice. The status line always
 *    states where requests go, and while the deterministic planner is selected
 *    the section says plainly that no network request is made.
 *
 * The API key never lives in this component's persisted state: it is sealed with
 * the device key (WebCrypto `sealSecret`, or the OS keychain through the desktop
 * bridge) by a `SecretStore`, and only `vault:model-provider` is stored.
 */
import { MODEL_PRESETS, modelPreset } from '../../../core/model/presets';
import { useEffect, useState } from 'react';
import { useAppState, useStore } from '../../../app/store-context';
import { hasKey, registerMessages, useI18n, useT } from '../../../core/i18n';
import type { Model } from '../../../core/types';
import { modelStatusFromVerification, type ModelFileState } from '../../../core/models/trust';
import {
  DEFAULT_BASE_URLS,
  DEFAULT_STORED_PROVIDER,
  MODEL_PROVIDER_SECRET_REF,
  createModelProvider,
  isProviderConfigured,
  loadStoredProvider,
  lookupFrom,
  normalizeStoredProvider,
  providerDescriptor,
  saveStoredProvider,
  toProviderConfig,
  validateProviderDraft,
  type ProviderIssue,
  type ProviderKind,
  type SecretStore,
  type StoredModelProvider,
} from '../../../core/model';
// One store for the whole app: the model port resolves the same vault reference
// this page seals, otherwise the provider would silently fall back to the planner.
import { sharedSecretStore } from '../../../app/secrets';
import { FetchTransport } from '../../../core/net/transport';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Modal,
  Segmented,
  Select,
  Skeleton,
  StatusDot,
  useToast,
} from '../../../design/ui';
import { Icon, type IconId } from '../../../design/Icon';
import { detectHardware, type HardwareInfo } from './hardware';
import { Block, Section, SimulatedBadge } from './shared';

registerMessages({
  en: {
    /* ---- provider block ---- */
    'settings.mp.title': 'Model provider',
    'settings.mp.desc':
      'The deterministic planner needs no model at all. A real endpoint is an explicit choice, and the status line below always says where requests go.',
    'settings.mp.modeLabel': 'How should Omni think?',
    'settings.mp.modeLocal': 'On-device planner (offline)',
    'settings.mp.modeModel': 'Connect a model',
    'settings.mp.modeLocalHint': 'No account, no API key, nothing leaves this machine. Good for planning and common tasks; complex questions will honestly say they need a model.',
    'settings.mp.modeModelHint': 'Pick a provider and paste your API key. Smarter answers; requests go to that provider only after you save.',
    'settings.mp.advanced': 'Advanced settings',
    'settings.mp.advancedShow': 'Advanced settings (endpoint, model name, protocol)',
    'settings.mp.advancedHide': 'Hide advanced settings',
    'settings.mp.simpleHint': 'Pick a provider and paste your API key — the endpoint and model name are filled in for you. Only change them under advanced settings if you know you need to.',
    'settings.mp.presetLabel': 'Quick preset',
    'settings.mp.presetHint': 'Fills the endpoint and model name. Nothing is sent until you save.',
    'settings.mp.preset.choose': 'Choose a provider…',
    'settings.mp.preset.custom': 'Custom endpoint',
    'settings.mp.preset.deepseek': 'DeepSeek',
    'settings.mp.preset.moonshot': 'Moonshot (Kimi)',
    'settings.mp.preset.qwen': 'Qwen (DashScope)',
    'settings.mp.preset.siliconflow': 'SiliconFlow',
    'settings.mp.preset.openai': 'OpenAI',
    'settings.mp.preset.ollama': 'Ollama (local)',
    'settings.mp.kindLabel': 'Provider',
    'settings.mp.kind.deterministic': 'Deterministic planner (no network)',
    'settings.mp.kind.openai-compatible': 'OpenAI-compatible endpoint',
    'settings.mp.kind.ollama': 'Ollama',
    'settings.mp.baseUrlLabel': 'Base URL',
    'settings.mp.baseUrlHint': 'Without /v1: the adapter appends /v1/chat/completions itself.',
    'settings.mp.baseUrlHintOllama': 'Without /api: the adapter appends /api/chat and probes /api/tags.',
    'settings.mp.modelLabel': 'Model name',
    'settings.mp.modelHint': 'Sent as the model field. The plan stays limited to the closed intent catalogue.',
    'settings.mp.keyLabel': 'API key',
    'settings.mp.keyHint':
      'Sealed with the device key and kept out of storage: only the vault reference is written, never the key.',
    'settings.mp.keyHintOptional': 'Only needed when the endpoint sits behind an authenticating proxy.',
    'settings.mp.keyPlaceholder': 'Paste the key to seal it',
    'settings.mp.keySave': 'Seal key',
    'settings.mp.keyForget': 'Forget key',
    'settings.mp.keyStored': 'Sealed · {ref}',
    'settings.mp.keyNone': 'No key sealed for this provider',
    'settings.mp.keyChecking': 'Checking the vault',
    'settings.mp.keyError': 'The device key is unavailable, so the key was not stored',
    'settings.mp.keySealedToast': 'Key sealed with the device key',
    'settings.mp.keyForgottenToast': 'Sealed key removed',
    'settings.mp.keyMissingInput': 'Enter a key first',
    'settings.mp.test': 'Test connection',
    'settings.mp.testing': 'Testing',
    'settings.mp.testOk': 'Reachable · {ms} ms',
    'settings.mp.testFail': 'Unreachable',
    'settings.mp.testDetail': 'Detail',
    'settings.mp.testHint': 'Runs one GET {path} with a short timeout. This is the only request this section makes.',
    'settings.mp.testUnavailable': 'The deterministic planner has no endpoint to test.',
    'settings.mp.save': 'Save provider',
    'settings.mp.saved': 'Provider saved',
    'settings.mp.saveFailed': 'The provider could not be saved (storage is blocked)',
    'settings.mp.reset': 'Back to deterministic',
    'settings.mp.resetToast': 'Back to the deterministic planner',
    'settings.mp.statusOffline': 'No provider configured: no network request is made for planning.',
    'settings.mp.statusLocal': 'Configured: requests go to {target} and stay on this machine.',
    'settings.mp.statusRemote': 'Configured: requests leave this machine for {target}.',
    'settings.mp.statusNotEnabled': 'Not enabled yet: nothing is sent until you save the provider.',
    'settings.mp.unsaved': 'Unsaved changes: the planner keeps using the saved provider until you save.',
    'settings.mp.egressTitle': 'Saving this provider sends prompts off this machine',
    'settings.mp.egressBody':
      'While this provider is enabled, the prompt and the model answer travel to {target}. Nothing else is sent: no screen, clipboard, files or telemetry.',
    'settings.mp.localTitle': 'This endpoint is on this machine',
    'settings.mp.localBody': 'Requests go to {target} over the loopback interface, so inference stays local.',
    'settings.mp.costNote': 'Cost is not tracked for a generic endpoint: the ledger records tokens, not a made-up price.',
    'settings.mp.catalogueNote':
      'The model may only choose from the closed intent catalogue. Anything else falls back to the deterministic planner.',
    'settings.mp.sectionDescConfigured': 'A model endpoint is configured. The status line states where requests go.',
    'settings.mp.err.base-url-invalid': 'Enter an http(s) URL without credentials.',
    'settings.mp.err.model-missing': 'Enter the model name the endpoint serves.',
    'settings.mp.err.base-url-insecure': 'Plain http to a remote host sends the key unencrypted.',
    'settings.mp.err.key-missing': 'A remote endpoint usually needs a key.',
  },
  zh: {
    /* ---- provider block ---- */
    'settings.mp.title': '模型提供商',
    'settings.mp.desc': '确定性规划器完全不需要模型。接入真实端点是一次明确的选择，下面的状态行始终说明请求发往何处。',
    'settings.mp.modeLabel': 'Omni 如何思考',
    'settings.mp.modeLocal': '本机规划（离线）',
    'settings.mp.modeModel': '接入模型服务',
    'settings.mp.modeLocalHint': '无需账号、无需 API Key，任何数据都不出本机。适合规划与常见任务；复杂问题会如实提示需要模型。',
    'settings.mp.modeModelHint': '选服务商、粘贴 API Key。回答更聪明；只有保存之后请求才会发给该服务商。',
    'settings.mp.advanced': '高级设置',
    'settings.mp.advancedShow': '高级设置（服务地址、模型名称、协议类型）',
    'settings.mp.advancedHide': '收起高级设置',
    'settings.mp.simpleHint': '选一个服务商，把 API Key 粘进来就行——服务地址和模型名已经替你填好。只有确实需要改时再展开高级设置。',
    'settings.mp.presetLabel': '快速预设',
    'settings.mp.presetHint': '自动填入服务地址与模型名称。保存之前不会发出任何请求。',
    'settings.mp.preset.choose': '选择模型服务商…',
    'settings.mp.preset.custom': '自定义端点',
    'settings.mp.preset.deepseek': 'DeepSeek（深度求索）',
    'settings.mp.preset.moonshot': 'Moonshot（Kimi）',
    'settings.mp.preset.qwen': '通义千问（DashScope）',
    'settings.mp.preset.siliconflow': '硅基流动',
    'settings.mp.preset.openai': 'OpenAI',
    'settings.mp.preset.ollama': 'Ollama（本地）',
    'settings.mp.kindLabel': '提供商',
    'settings.mp.kind.deterministic': '确定性规划器（不联网）',
    'settings.mp.kind.openai-compatible': 'OpenAI 兼容端点',
    'settings.mp.kind.ollama': 'Ollama 本地推理',
    'settings.mp.baseUrlLabel': '基础地址',
    'settings.mp.baseUrlHint': '不要带 /v1：适配器会自行拼接 /v1/chat/completions。',
    'settings.mp.baseUrlHintOllama': '不要带 /api：适配器会自行拼接 /api/chat，并探测 /api/tags。',
    'settings.mp.modelLabel': '模型名称',
    'settings.mp.modelHint': '作为 model 字段发送。规划仍受封闭意图目录限制。',
    'settings.mp.keyLabel': 'API 密钥',
    'settings.mp.keyHint': '用设备密钥封存，不写入存储：只写入保管库引用，绝不写入密钥本身。',
    'settings.mp.keyHintOptional': '仅当端点位于需要鉴权的代理之后时才需要。',
    'settings.mp.keyPlaceholder': '粘贴密钥以封存',
    'settings.mp.keySave': '封存密钥',
    'settings.mp.keyForget': '删除密钥',
    'settings.mp.keyStored': '已封存 · {ref}',
    'settings.mp.keyNone': '该提供商尚未封存密钥',
    'settings.mp.keyChecking': '正在检查保管库',
    'settings.mp.keyError': '设备密钥不可用，密钥未保存',
    'settings.mp.keySealedToast': '密钥已用设备密钥封存',
    'settings.mp.keyForgottenToast': '已删除封存的密钥',
    'settings.mp.keyMissingInput': '请先输入密钥',
    'settings.mp.test': '测试连接',
    'settings.mp.testing': '测试中',
    'settings.mp.testOk': '可连通 · {ms} 毫秒',
    'settings.mp.testFail': '无法连通',
    'settings.mp.testDetail': '详情',
    'settings.mp.testHint': '发起一次带短超时的 GET {path}；这是本区域唯一的网络请求。',
    'settings.mp.testUnavailable': '确定性规划器没有可测试的端点。',
    'settings.mp.save': '保存提供商',
    'settings.mp.saved': '提供商已保存',
    'settings.mp.saveFailed': '无法保存提供商（存储被阻止）',
    'settings.mp.reset': '回到确定性规划器',
    'settings.mp.resetToast': '已回到确定性规划器',
    'settings.mp.statusOffline': '尚未配置提供商：规划过程中不发起任何网络请求。',
    'settings.mp.statusLocal': '已配置：请求发往 {target}，不离开本机。',
    'settings.mp.statusRemote': '已配置：请求会离开本机，发往 {target}。',
    'settings.mp.statusNotEnabled': '尚未启用：在你保存提供商之前不会发送任何请求。',
    'settings.mp.unsaved': '有未保存的更改：在你保存之前，规划器仍使用已保存的提供商。',
    'settings.mp.egressTitle': '保存该提供商后，提示词会离开本机',
    'settings.mp.egressBody': '启用该提供商期间，提示词与模型回答会发往 {target}。除此之外不会发送任何内容：不包括屏幕、剪贴板、文件或遥测。',
    'settings.mp.localTitle': '该端点位于本机',
    'settings.mp.localBody': '请求通过回环地址发往 {target}，推理始终留在本机。',
    'settings.mp.costNote': '通用端点不跟踪费用：账本只记录 token 数量，不会虚构金额。',
    'settings.mp.catalogueNote': '模型只能从封闭意图目录中选择；其他输出都会回退到确定性规划器。',
    'settings.mp.sectionDescConfigured': '已配置模型端点。状态行会说明请求发往何处。',
    'settings.mp.err.base-url-invalid': '请输入不含凭据的 http(s) 地址。',
    'settings.mp.err.model-missing': '请输入端点提供的模型名称。',
    'settings.mp.err.base-url-insecure': '对远程主机使用明文 http 会使密钥以未加密形式传输。',
    'settings.mp.err.key-missing': '远程端点通常需要密钥。',
  },
});

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 ** 2);
  if (mb >= 1) return `${mb.toFixed(0)} MB`;
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

const VERIFY_META: Record<Model['verified'], { tone: 'success' | 'warn' | 'danger'; icon: IconId; key: string }> = {
  signature_verified: { tone: 'success', icon: 'i-shield', key: 'settings.models.verifiedSignature' },
  hash_verified: { tone: 'success', icon: 'i-check', key: 'settings.models.verifiedHash' },
  unverified: { tone: 'warn', icon: 'i-help', key: 'settings.models.unverified' },
  signature_failed: { tone: 'danger', icon: 'i-alert', key: 'settings.models.verifyFailed' },
};

type KeyPhase = 'checking' | 'empty' | 'sealed' | 'error';

type TestState =
  | { status: 'idle' }
  | { status: 'testing' }
  | { status: 'ok'; latencyMs: number; detail?: string }
  | { status: 'fail'; code: string; detail?: string };

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function ModelsSection() {
  const t = useT();
  const { formatNumber } = useI18n();
  const store = useStore();
  const toast = useToast();
  const models = useAppState((state) => state.models);
  const settings = useAppState((state) => state.settings);
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [downloadTarget, setDownloadTarget] = useState<Model | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'loadUnverified' | 'delete'; model: Model } | null>(null);

  // `saved` is what the planner will actually use (its port reads the same record);
  // `draft` is the form. The status line below always describes `saved`, so the UI
  // and the planner cannot disagree, and a dirty form is called out explicitly.
  const [saved, setSaved] = useState<StoredModelProvider>(() => loadStoredProvider(storage()));
  const [draft, setDraft] = useState<StoredModelProvider>(saved);
  const [keyPhase, setKeyPhase] = useState<KeyPhase>('checking');
  const [keyInput, setKeyInput] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [test, setTest] = useState<TestState>({ status: 'idle' });

  // The same singleton the planner resolves through (`app/model-port.ts`), so a
  // key sealed here is the key a plan uses. Plaintext only exists between the
  // input and the seal call.
  const [secretStore] = useState<SecretStore>(() => sharedSecretStore());

  useEffect(() => {
    const handle = window.setTimeout(() => setHardware(detectHardware()), 420);
    return () => window.clearTimeout(handle);
  }, []);

  useEffect(() => {
    let alive = true;
    void secretStore
      .held(MODEL_PROVIDER_SECRET_REF)
      .then((held) => {
        if (alive) setKeyPhase(held ? 'sealed' : 'empty');
      })
      .catch(() => {
        if (alive) setKeyPhase('error');
      });
    return () => {
      alive = false;
    };
  }, [secretStore]);

  const resident = models.find((model) => model.loaded) ?? null;
  const tiny = models.find((model) => model.tier === 'tiny') ?? null;
  const validation = validateProviderDraft(draft);
  const configured = isProviderConfigured(saved);
  // Start from what is actually saved: a matching preset, 'custom' for a hand-typed
  // endpoint, or empty (nothing chosen yet — the deterministic planner is in use).
  const [preset, setPreset] = useState(() => {
    const match = MODEL_PRESETS.find((item) => item.kind === saved.kind && item.baseUrl === saved.baseUrl && item.model === saved.model);
    if (match) return match.id;
    return isProviderConfigured(saved) ? 'custom' : '';
  });
  // Ordinary users see: provider preset + key. Endpoint/model/protocol are one click away.
  const [advanced, setAdvanced] = useState(false);
  const descriptor = providerDescriptor(saved);
  const draftDescriptor = providerDescriptor(draft);
  const target = descriptor.label;
  const dirty = JSON.stringify(normalizeStoredProvider(draft)) !== JSON.stringify(saved);
  const showErrors = draft.kind !== 'deterministic';
  const canTest = draft.kind !== 'deterministic' && validation.ok;
  const healthPath = draft.kind === 'ollama' ? '/api/tags' : '/v1/models';

  const issueText = (issue: ProviderIssue): string => t(`settings.mp.err.${issue}`);

  /**
   * A mapped failure code always becomes translated copy when the §8.4 table has
   * it; otherwise the raw code is shown, which is honest and never invents a
   * sentence. (Codes like SSRF_BLOCKED are reachable when a user types a metadata
   * endpoint as the base URL.)
   */
  const errorText = (code: string): string => {
    const key = `error.${code}`;
    return hasKey('en', key) ? t(key) : code;
  };

  /**
   * Write the record and keep the form in sync. `saved` only moves when the write
   * actually succeeded, so a blocked storage can never make the status claim a
   * provider the planner cannot see.
   */
  const persist = (next: StoredModelProvider): boolean => {
    const ok = saveStoredProvider(storage(), next);
    setDraft(next);
    if (ok) setSaved(next);
    return ok;
  };

  const changeKind = (kind: ProviderKind) => {
    setTest({ status: 'idle' });
    // A mode switch is a persisted decision, not a form edit: it immediately
    // disables the old provider so nothing is sent while the new one is unset.
    persist({
      ...draft,
      kind,
      baseUrl: kind === draft.kind ? draft.baseUrl : DEFAULT_BASE_URLS[kind],
      enabled: false,
    });
  };

  const sealKey = async () => {
    const plaintext = keyInput.trim();
    if (!plaintext) {
      toast.push({ message: t('settings.mp.keyMissingInput'), tone: 'warn' });
      return;
    }
    setKeyBusy(true);
    try {
      await secretStore.put(MODEL_PROVIDER_SECRET_REF, plaintext);
      persist({ ...draft, apiKeyRef: MODEL_PROVIDER_SECRET_REF });
      setKeyInput('');
      setKeyPhase('sealed');
      setTest({ status: 'idle' });
      toast.push({ message: t('settings.mp.keySealedToast'), tone: 'success' });
    } catch {
      setKeyPhase('error');
      toast.push({ message: t('settings.mp.keyError'), tone: 'danger' });
    } finally {
      setKeyBusy(false);
    }
  };

  const forgetKey = async () => {
    setKeyBusy(true);
    try {
      await secretStore.forget(MODEL_PROVIDER_SECRET_REF);
      const next: StoredModelProvider = { ...draft };
      delete next.apiKeyRef;
      persist(next);
      setKeyPhase('empty');
      setTest({ status: 'idle' });
      toast.push({ message: t('settings.mp.keyForgottenToast'), tone: 'neutral' });
    } catch {
      setKeyPhase('error');
    } finally {
      setKeyBusy(false);
    }
  };

  const saveProvider = () => {
    if (!validation.ok) return;
    const stored = persist({ ...draft, enabled: draft.kind !== 'deterministic' });
    toast.push({ message: stored ? t('settings.mp.saved') : t('settings.mp.saveFailed'), tone: stored ? 'success' : 'danger' });
  };

  const resetProvider = () => {
    persist({ ...DEFAULT_STORED_PROVIDER });
    setTest({ status: 'idle' });
    setKeyInput('');
    toast.push({ message: t('settings.mp.resetToast'), tone: 'neutral' });
  };

  const mode: 'local' | 'model' = draft.kind === 'deterministic' ? 'local' : 'model';

  /**
   * The top-level choice ordinary users actually make: stay offline with the deterministic
   * planner, or connect a model. Switching to a model prefills the most common provider so
   * only the key is left; switching back to local is persisted immediately (like a kind
   * switch) so no orphaned remote provider keeps being used.
   */
  const switchMode = (next: 'local' | 'model') => {
    if (next === mode) return;
    if (next === 'local') {
      resetProvider();
      setPreset('');
      setAdvanced(false);
      return;
    }
    const chosen = modelPreset('deepseek') ?? MODEL_PRESETS[0];
    if (!chosen) return;
    setPreset(chosen.id);
    setAdvanced(false);
    setTest({ status: 'idle' });
    setDraft((current) => ({ ...current, kind: chosen.kind, baseUrl: chosen.baseUrl, model: chosen.model, enabled: false }));
  };

  const runHealthCheck = async () => {
    if (!canTest) return;
    setTest({ status: 'testing' });
    try {
      const provider = createModelProvider(toProviderConfig({ ...draft, enabled: true }), {
        transport: new FetchTransport({ configuredBases: settings.configuredBases }),
        readSecret: lookupFrom(secretStore),
        healthTimeoutMs: 5_000,
      });
      const health = await provider.healthCheck();
      setTest(
        health.ok
          ? { status: 'ok', latencyMs: health.latencyMs, ...(health.detail ? { detail: health.detail } : {}) }
          : { status: 'fail', code: health.errorCode ?? 'NET_ERROR', ...(health.detail ? { detail: health.detail } : {}) },
      );
    } catch (error) {
      setTest({ status: 'fail', code: 'NET_ERROR', detail: error instanceof Error ? error.message : 'net-error' });
    }
  };

  const verifyBridge = typeof window !== 'undefined' ? window.omni?.verifyModelFile : undefined;

  /** Real verification: hash the local file and check its detached signature. */
  const verifyModel = async (model: Model) => {
    if (!verifyBridge) {
      toast.push({ message: t('settings.models.verifyDesktopOnly'), tone: 'warn' });
      return;
    }
    setVerifyingId(model.id);
    try {
      const result = await verifyBridge({ path: model.location });
      if (!result?.ok) {
        if (result?.canceled) return;
        const missing = result?.code === 'MODEL_FILE_MISSING' || result?.code === 'MODEL_PATH_MISSING' || result?.code === 'MODEL_FILE_UNREADABLE';
        toast.push({
          message: missing ? t('settings.models.verifyMissing', { path: model.location }) : t('settings.models.verifyFailed'),
          tone: 'warn',
        });
        return;
      }
      const verified = modelStatusFromVerification(result.state);
      store.applyModelVerification(model.id, {
        verified,
        ...(result.sha256 ? { sha256: result.sha256 } : {}),
        ...(result.sizeBytes !== undefined ? { sizeText: formatBytes(result.sizeBytes) } : {}),
      });
      toast.push({
        message: t(
          verified === 'signature_verified'
            ? 'settings.models.verifyOk'
            : verified === 'signature_failed'
              ? 'settings.models.verifyBad'
              : 'settings.models.verifyUnsigned',
          { name: model.name },
        ),
        tone: verified === 'signature_failed' ? 'danger' : verified === 'signature_verified' ? 'success' : 'warn',
      });
    } catch {
      toast.push({ message: t('settings.models.verifyFailed'), tone: 'danger' });
    } finally {
      setVerifyingId(null);
    }
  };

  const requestLoad = (model: Model) => {
    if (model.verified === 'signature_failed') return;
    // User choice: an unverified file only loads after an explicit confirmation.
    if (model.verified === 'unverified') {
      setConfirm({ kind: 'loadUnverified', model });
      return;
    }
    store.setModelLoaded(model.id, true);
    toast.push({ message: t('settings.models.loadedToast', { name: model.name }), tone: 'success' });
  };

  return (
    <Section
      titleKey="settings.models.title"
      descKey="settings.models.desc"
      actions={
        <div className="row row-gap-2">
          {resident ? (
            <Badge tone="accent" title={t('settings.models.residentHint')}>
              <Icon name="i-cpu" size={11} />
              {resident.name}
            </Badge>
          ) : null}
          <Button variant="secondary" icon="i-upload" onClick={() => setImportOpen(true)}>
            {t('settings.models.import')}
          </Button>
        </div>
      }
    >
      <Alert tone="info" title={t('settings.models.localTitle')}>
        {t('settings.models.localBody')}
      </Alert>

      {models.length === 0 ? (
        <Card padded>
          <EmptyState
            icon="i-cpu"
            title={t('settings.models.emptyTitle')}
            description={t('settings.models.emptyDesc')}
            action={
              <Button variant="primary" size="sm" icon="i-upload" onClick={() => setImportOpen(true)}>
                {t('settings.models.import')}
              </Button>
            }
          />
        </Card>
      ) : (
        <Card padded>
          <ul className="set-entry-list">
            {models.map((model) => {
              const meta = VERIFY_META[model.verified];
              const failed = model.verified === 'signature_failed';
              return (
                <li key={model.id} className="set-entry">
                  <div className="set-entry__head">
                    <div className="set-entry__title">
                      <span className="fw-500">{model.name}</span>
                      {model.loaded ? (
                        <Badge tone="accent">
                          <Icon name="i-power" size={11} />
                          {t('settings.models.loaded')}
                        </Badge>
                      ) : null}
                      <Badge tone="neutral">{t(`settings.models.tier.${model.tier}`)}</Badge>
                    </div>
                    <div className="set-entry__actions">
                      {failed ? (
                        <span className="fs-xs danger-text row row-gap-1">
                          <Icon name="i-alert" size={12} />
                          {t('settings.models.notLoadable')}
                        </span>
                      ) : model.loaded ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon="i-power"
                          onClick={() => {
                            store.setModelLoaded(model.id, false);
                            toast.push({ message: t('settings.models.unloaded', { name: model.name }), tone: 'neutral' });
                          }}
                        >
                          {t('settings.models.unload')}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon="i-power"
                          onClick={() => requestLoad(model)}
                        >
                          {t('settings.models.load')}
                        </Button>
                      )}
                      {failed ? (
                        <Button size="sm" variant="ghost" icon="i-trash" onClick={() => setConfirm({ kind: 'delete', model })}>
                          {t('settings.models.delete')}
                        </Button>
                      ) : null}
                      {model.source !== 'bundled' ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon="i-shield"
                          loading={verifyingId === model.id}
                          disabled={verifyingId !== null}
                          onClick={() => void verifyModel(model)}
                        >
                          {verifyingId === model.id ? t('settings.models.verifying') : t('settings.models.verify')}
                        </Button>
                      ) : null}
                      {model.source !== 'offline import' && !model.loaded && !failed ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon="i-download"
                          onClick={() => setDownloadTarget(model)}
                        >
                          {t('common.download')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <div className="set-entry__meta">
                    <span className="set-meta">
                      <span className="set-meta__k">{t('settings.models.col.size')}</span>
                      <span className="tabular">{model.size}</span>
                    </span>
                    <span className="set-meta">
                      <span className="set-meta__k">{t('settings.models.col.quant')}</span>
                      <span className="mono">{model.quantization}</span>
                    </span>
                    <span className="set-meta">
                      <span className="set-meta__k">{t('settings.models.col.context')}</span>
                      <span className="tabular">{formatNumber(model.contextTokens)}</span>
                    </span>
                    <Badge tone={meta.tone} title={t(`${meta.key}Hint`)}>
                      <Icon name={meta.icon} size={11} />
                      {t(meta.key)}
                    </Badge>
                  </div>
                  <div className="set-entry__path">
                    <span className="mono">{model.location}</span>
                    <span className="mono subtle">{model.hash}</span>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="row row-gap-2 wrap set-entry__note">
            <span className="subtle fs-xs">{t('settings.models.downloadNote')}</span>
          </div>
        </Card>
      )}

      {models.some((model) => model.verified === 'signature_failed') ? (
        <Alert tone="danger" title={t('settings.models.failedTitle')} icon="i-alert">
          {t('settings.models.failedBody')}
        </Alert>
      ) : null}

      <Block title={t('settings.hardware.title')}>
        {!hardware ? (
          <div className="stack row-gap-2" role="status" aria-busy="true" aria-label={t('settings.hardware.detecting')}>
            <Skeleton width="40%" />
            <Skeleton width="55%" />
            <Skeleton width="35%" />
          </div>
        ) : (
          <>
            <dl className="kv">
              {hardware.rows.map((row) => (
                <div key={row.labelKey} style={{ display: 'contents' }}>
                  <dt>{t(row.labelKey)}</dt>
                  <dd className="row row-gap-2">
                    <span className="tabular">{row.value}</span>
                    <Badge tone={row.source === 'detected' ? 'success' : 'neutral'}>
                      {row.source === 'detected' ? t('settings.hardware.detected') : t('settings.hardware.sample')}
                    </Badge>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="field__hint">{t('settings.hardware.note')}</p>
            <div className="row between">
              <Button size="sm" variant="ghost" icon="i-refresh" onClick={() => { setHardware(null); window.setTimeout(() => setHardware(detectHardware()), 500); }}>
                {t('settings.hardware.redetect')}
              </Button>
              <span className="subtle fs-xs">
                {hardware.canRunStandard ? t('settings.hardware.canStandard') : t('settings.hardware.tinyOnly')}
              </span>
            </div>
          </>
        )}
      </Block>

      {tiny ? (
        <Alert tone="warn" title={t('settings.models.tinyTitle', { name: tiny.name })} icon="i-cpu">
          {t('model.tinyCapability')}
        </Alert>
      ) : null}

      <Modal
        open={Boolean(confirm)}
        onClose={() => setConfirm(null)}
        title={confirm ? t(confirm.kind === 'delete' ? 'settings.models.deleteTitle' : 'settings.models.unverifiedTitle') : ''}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant={confirm?.kind === 'delete' ? 'danger' : 'primary'}
              icon={confirm?.kind === 'delete' ? 'i-trash' : 'i-power'}
              onClick={() => {
                if (!confirm) return;
                if (confirm.kind === 'delete') {
                  store.removeModel(confirm.model.id);
                  toast.push({ message: t('settings.models.deleted', { name: confirm.model.name }), tone: 'neutral' });
                } else {
                  store.setModelLoaded(confirm.model.id, true);
                  toast.push({ message: t('settings.models.loadedToast', { name: confirm.model.name }), tone: 'success' });
                }
                setConfirm(null);
              }}
            >
              {t(confirm?.kind === 'delete' ? 'settings.models.deleteConfirm' : 'settings.models.unverifiedOk')}
            </Button>
          </>
        }
      >
        <p className="field__hint">
          {confirm
            ? t(confirm.kind === 'delete' ? 'settings.models.deleteBody' : 'settings.models.unverifiedConfirm', { name: confirm.model.name })
            : null}
        </p>
      </Modal>

      <ImportModelModal open={importOpen} onClose={() => setImportOpen(false)} />
      <DownloadModelModal model={downloadTarget} onClose={() => setDownloadTarget(null)} />
    </Section>
  );
}

function ImportModelModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const [name, setName] = useState('');
  const [size, setSize] = useState('');
  const [quantization, setQuantization] = useState('Q4_K_M');
  const [hash, setHash] = useState('sha256:');
  const [location, setLocation] = useState('~/Omni/models/');
  const [tier, setTier] = useState<Model['tier']>('standard');
  const [contextTokens, setContextTokens] = useState('32768');
  const [verification, setVerification] = useState<{ state: ModelFileState; sha256: string } | null>(null);
  const pickBridge = typeof window !== 'undefined' ? window.omni?.verifyModelFile : undefined;

  useEffect(() => {
    if (!open) return;
    setName('');
    setSize('');
    setQuantization('Q4_K_M');
    setHash('sha256:');
    setLocation('~/Omni/models/');
    setTier('standard');
    setContextTokens('32768');
    setVerification(null);
  }, [open]);

  const pickFile = async () => {
    if (!pickBridge) {
      toast.push({ message: t('settings.models.importPickUnavailable'), tone: 'warn' });
      return;
    }
    const result = await pickBridge({});
    if (!result?.ok || !result.sha256) return;
    const base = (result.name ?? 'model').replace(/\.[^.]+$/, '');
    setName(base);
    setSize(result.sizeBytes !== undefined ? formatBytes(result.sizeBytes) : '');
    setLocation(result.path ?? '');
    setHash(`sha256:${result.sha256}`);
    setVerification({ state: result.state ?? 'unverified', sha256: result.sha256 });
  };

  const valid = name.trim().length > 0 && (verification ? true : hash.trim().length > 7) && Number(contextTokens) > 0;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('settings.models.importTitle')}
      description={t('settings.models.importDesc')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            icon="i-upload"
            disabled={!valid}
            onClick={() => {
              store.importModel(
                {
                  id: `model-import-${Date.now()}`,
                  name: name.trim(),
                  size: size.trim() || '—',
                  quantization: quantization.trim() || '—',
                  hash: verification ? `sha256:${verification.sha256}` : hash.trim(),
                  location: location.trim() || '—',
                  tier,
                  contextTokens: Math.round(Number(contextTokens)),
                },
                {
                  verified: verification ? modelStatusFromVerification(verification.state) : 'unverified',
                  ...(verification ? { source: t('settings.models.importVerifiedSource') } : {}),
                },
              );
              toast.push({ message: t('settings.models.imported', { name: name.trim() }), tone: 'success' });
              onClose();
            }}
          >
            {t('settings.models.importConfirm')}
          </Button>
        </>
      }
    >
      <div className="stack row-gap-3">
        <Alert tone={verification ? 'info' : 'info'}>{t('settings.models.importNote')}</Alert>
        <div className="row row-gap-2 wrap">
          <Button size="sm" variant="secondary" icon="i-upload" onClick={() => void pickFile()}>
            {t('settings.models.importPick')}
          </Button>
          {verification ? (
            <Badge tone={VERIFY_META[modelStatusFromVerification(verification.state)].tone}>
              <Icon name={VERIFY_META[modelStatusFromVerification(verification.state)].icon} size={11} />
              {t('settings.models.importVerification', { state: t(VERIFY_META[modelStatusFromVerification(verification.state)].key) })}
            </Badge>
          ) : null}
        </div>
        {!pickBridge ? <p className="field__hint">{t('settings.models.importPickUnavailable')}</p> : null}
        <Field label={t('settings.models.fieldName')} htmlFor="import-name">
          <Input id="import-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="mistral-small" />
        </Field>
        <div className="setgrid">
          <Field label={t('settings.models.fieldSize')} htmlFor="import-size">
            <Input id="import-size" value={size} onChange={(event) => setSize(event.target.value)} placeholder="7.1 GB" />
          </Field>
          <Field label={t('settings.models.fieldQuant')} htmlFor="import-quant">
            <Input id="import-quant" value={quantization} onChange={(event) => setQuantization(event.target.value)} />
          </Field>
        </div>
        <Field label={t('settings.models.fieldHash')} hint={t('settings.models.fieldHashHint')} htmlFor="import-hash">
          <Input id="import-hash" className="mono" value={hash} onChange={(event) => setHash(event.target.value)} />
        </Field>
        <Field label={t('settings.models.fieldLocation')} htmlFor="import-location">
          <Input id="import-location" className="mono" value={location} onChange={(event) => setLocation(event.target.value)} />
        </Field>
        <div className="setgrid">
          <Field label={t('settings.models.fieldTier')} htmlFor="import-tier">
            <Select id="import-tier" value={tier} onChange={(event) => setTier(event.target.value as Model['tier'])}>
              <option value="tiny">{t('settings.models.tier.tiny')}</option>
              <option value="standard">{t('settings.models.tier.standard')}</option>
              <option value="large">{t('settings.models.tier.large')}</option>
            </Select>
          </Field>
          <Field label={t('settings.models.fieldContext')} htmlFor="import-context">
            <Input id="import-context" type="number" min={512} value={contextTokens} onChange={(event) => setContextTokens(event.target.value)} />
          </Field>
        </div>
        <div className="row row-gap-2">
          <SimulatedBadge labelKey="settings.models.importSimulated" />
          <span className="subtle fs-xs">{t('settings.models.importSimulatedHint')}</span>
        </div>
      </div>
    </Modal>
  );
}

/** Real download from a user-supplied https URL (desktop bridge required). */
function DownloadModelModal({ model, onClose }: { model: Model | null; onClose: () => void }) {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const [url, setUrl] = useState('');
  const [fileName, setFileName] = useState('');
  const [hash, setHash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bridge = typeof window !== 'undefined' ? window.omni?.downloadModel : undefined;

  useEffect(() => {
    if (!model) return;
    setUrl('');
    setHash('');
    setError(null);
    setBusy(false);
    const slug = model.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'model';
    setFileName(`${slug}.gguf`);
  }, [model]);

  const close = () => {
    if (!busy) onClose();
  };

  const mapError = (code: string): string => {
    if (code === 'MODEL_URL_INVALID') return t('settings.models.download.errUrl');
    if (code === 'MODEL_URL_INSECURE') return t('settings.models.download.errInsecure');
    if (code === 'MODEL_HASH_INVALID') return t('settings.models.download.errHash');
    if (code === 'MODEL_EXISTS') return t('settings.models.download.errExists');
    if (code === 'MODEL_HASH_MISMATCH') return t('settings.models.download.errMismatch');
    if (code === 'MODEL_TOO_LARGE' || code === 'MODEL_TOO_MANY_REDIRECTS' || code === 'MODEL_DOWNLOAD_TIMEOUT' || code.startsWith('MODEL_HTTP_')) {
      return t('settings.models.download.errNetwork', { code });
    }
    return t('settings.models.download.errGeneric');
  };

  const start = async () => {
    if (!model) return;
    if (!bridge) {
      setError(t('settings.models.download.errDesktop'));
      return;
    }
    const trimmedUrl = url.trim();
    if (!/^https:\/\//i.test(trimmedUrl)) {
      setError(t('settings.models.download.errInsecure'));
      return;
    }
    setBusy(true);
    setError(null);
    let result;
    try {
      result = await bridge({ url: trimmedUrl, fileName: fileName.trim() || undefined, expectedSha256: hash.trim() || undefined });
    } catch {
      result = { ok: false as const, code: 'MODEL_DOWNLOAD_FAILED' };
    }
    setBusy(false);
    if (!result?.ok) {
      setError(mapError(result?.code ?? 'MODEL_DOWNLOAD_FAILED'));
      return;
    }
    store.applyModelDownload(model.id, {
      path: result.path,
      sha256: result.sha256,
      sizeText: formatBytes(result.sizeBytes),
      hashVerified: result.hashVerified,
    });
    toast.push({
      message: t(result.hashVerified ? 'settings.models.download.okHashed' : 'settings.models.download.ok', {
        name: model.name,
        size: formatBytes(result.sizeBytes),
      }),
      tone: 'success',
    });
    onClose();
  };

  return (
    <Modal
      open={model !== null}
      onClose={close}
      title={t('settings.models.download.title', { name: model?.name ?? '' })}
      description={t('settings.models.download.desc')}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" icon="i-download" loading={busy} disabled={busy || !url.trim()} onClick={() => void start()}>
            {busy ? t('settings.models.download.busy') : t('common.download')}
          </Button>
        </>
      }
    >
      <div className="stack row-gap-3">
        <Field label={t('settings.models.download.urlLabel')} hint={t('settings.models.download.urlHint')} htmlFor="dl-url">
          <Input id="dl-url" className="mono" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://huggingface.co/…/model.gguf" />
        </Field>
        <Field label={t('settings.models.download.nameLabel')} hint={t('settings.models.download.nameHint')} htmlFor="dl-name">
          <Input id="dl-name" className="mono" value={fileName} onChange={(event) => setFileName(event.target.value)} />
        </Field>
        <Field label={t('settings.models.download.hashLabel')} hint={t('settings.models.download.hashHint')} htmlFor="dl-hash">
          <Input id="dl-hash" className="mono" value={hash} onChange={(event) => setHash(event.target.value)} placeholder="sha256:…" />
        </Field>
        {error ? <Alert tone="danger">{error}</Alert> : null}
      </div>
    </Modal>
  );
}
