/**
 * Message routing: what a sentence *is* before anything happens to it.
 *
 * The product used to have one exit — "task" — so "你好" or "怎么切换主题" could become a
 * plan whose first step the policy kernel blocked. This module answers one question
 * without touching state: is this sentence
 *   a small talk reply, a product-help question, a status query, a general question
 *   (answered by a model), an ambiguous request that should be clarified, a contextual
 *   command, or a work order for the planner?
 *
 * The rules are deliberately explicit and table-driven so `tests/chat-router.test.ts`
 * can pin whole categories of sentences instead of one-off phrases.
 */
import { detectIntent, INTENTS } from '../engine/intents';

export type ChatIntent = 'greeting' | 'thanks' | 'ack' | 'identity' | 'capabilities' | 'time' | 'date';

export type StatusId =
  | 'tasks'
  | 'runningTasks'
  | 'approvals'
  | 'employees'
  | 'connectors'
  | 'memory'
  | 'settings'
  | 'version'
  | 'storage'
  | 'audit'
  | 'errors'
  | 'backups'
  | 'diagnostics'
  | 'lastTask'
  | 'dataLocation';

export type CommandId = 'stop' | 'continue' | 'retry';

export type RouteRef =
  | { kind: 'greeting' }
  | { kind: 'thanks' }
  | { kind: 'ack' }
  | { kind: 'identity' }
  | { kind: 'capabilities' }
  | { kind: 'time' }
  | { kind: 'date' }
  | { kind: 'help'; id: string }
  | { kind: 'status'; id: StatusId }
  /** Local, grounded answers about the current workspace (no model required). */
  | { kind: 'briefing' }
  | { kind: 'nextStep' }
  | { kind: 'explain' }
  | { kind: 'find'; query: string }
  /** A short pronoun follow-up (“它呢”, “那这个呢”) about the last referenced task. */
  | { kind: 'followUp' }
  /** Save a prompt as a reusable shortcut: “保存为快捷指令 名称：完整指令”. */
  | { kind: 'saveShortcut'; name: string; prompt: string }
  /** Chat memory commands: “记住：…” writes a memory, “还记得关于…吗” recalls one. */
  | { kind: 'remember'; content: string }
  | { kind: 'recall'; query: string }
  | { kind: 'question' }
  | { kind: 'ambiguous' }
  | { kind: 'command'; id: CommandId }
  | { kind: 'task' };

/* ------------------------------------------------------------ normalising */

/** Lower-case, NFKC, all punctuation/spaces gone, trailing particle removed. */
export function normaliseText(text: string): string {
  return text
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s?？!！。.,，、~～…:：;；"'“”‘’()（）【】\[\]<>《》|]+/g, '');
}

const stripParticles = (value: string): string => value.replace(/[呢吗呀啊吧嘛]+$/, '');

const hasHan = (value: string): boolean => /[\u4e00-\u9fff]/.test(value);

/** Latin words need word boundaries; CJK substrings are matched as-is. */
function containsKeyword(raw: string, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return false;
  if (!hasHan(kw)) {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i').test(raw);
  }
  return normaliseText(raw).includes(normaliseText(kw));
}

/* --------------------------------------------------------- small talk sets */

const GREETINGS = new Set([
  '你好', '您好', '嗨', '哈喽', '哈啰', '嗨喽', '哈喽啊', '在吗', '在不在', '有人吗', '早上好', '早安',
  '上午好', '中午好', '下午好', '晚上好', '晚安', 'hi', 'hello', 'hey', 'yo', 'morning',
  'goodmorning', 'goodevening', 'goodafternoon', 'hithere', 'hellothere', 'hiya', 'greetings',
]);

const THANKS = new Set([
  '谢谢', '谢谢你', '谢谢您', '多谢', '多谢你', '感谢', '感谢你', '辛苦了', 'thanks', 'thankyou',
  'thankyouverymuch', 'thanksalot', 'thx', 'cheers',
]);

const ACKS = new Set([
  '好的', '好', '行', '可以', '对', '是的', '嗯', '嗯嗯', '哦', '明白', '明白了', '知道了', '知道', '收到',
  '没问题', '行吧', '好吧', '可以呀', '没错', '对的', '对呀', '好嘞', '好哒', 'ok啦', '了',
  '没问题了', '不用了', '算了', 'ok', 'okay', 'sure', 'gotit', 'alright', 'yes', 'yep', 'fine',
  'understood', 'noted', 'noproblem', 'cool', 'great', 'nice',
]);

const SORRY = new Set(['抱歉', '对不起', '不好意思', 'sorry', 'mybad', 'apologies']);
const BYES = new Set(['再见', '拜拜', '回头聊', '晚安', 'bye', 'goodbye', 'seeyou', 'goodnight', 'later']);

const IDENTITY = new Set([
  '你是谁', '你是什么', '你叫什么', '你叫什么名字', '你是干什么的', '你是做什么的',
  '介绍一下你自己', '介绍你自己', '自我介绍', '你是ai吗', '你是什么东西', '你是什么ai',
  '谁开发了你', '谁做的你', '你来自哪里', 'whoareyou', 'whatareyou', 'whatsyourname',
  'whatisyourname', 'introduceyourself', 'talkaboutyourself', 'whoareyoumadeby',
]);

const CAPABILITIES = new Set([
  '你能干什么', '你能做什么', '你会什么', '你能做啥', '能做什么', '能干啥', '你会干啥',
  '你有什么功能', '有什么功能', '你能帮我做什么', '你能帮我干嘛', '你能帮我什么',
  '你能干哪些事', '你还能干什么', '还能干什么', '你都会什么', '你会做什么',
  '你可以做什么', '你可以干什么', '你能干啥', '你的功能', '功能介绍', '你能帮我干点什么',
  '你有哪些功能', '你都有什么功能', '你可以帮我做什么', '你能帮我做什么事', '你都能做什么',
  '你还能做什么', '你能理解吗', '你能看图吗', '你能听语音吗', '你能上网吗', '你能读文件吗',
  '你能看到屏幕吗', '你能操作软件吗', '你能记住我吗', '你有记忆吗', '你是本地模型吗',
  '你免费吗', '你能离线用吗', '你支持中文吗', '你支持英文吗', '你支持哪些语言',
  '你支持哪些平台', '你有手机版吗', '你有mac版吗', '你有linux版吗', '你支持浏览器吗',
  'whatcanyoudo', 'whatcanyouhelpwith', 'whatdoyoudo', 'whatcanido', 'whatcanidohere',
  'capabilities', 'capability', 'whatareyourfeatures', 'whatareyourcapabilities',
  'helpmegetstarted', 'howdoyouwork', 'canyouunderstandme', 'canyouseeimages',
  'canyoulistentovoice', 'canyouaccessinternet', 'canyoureadfiles', 'canyouseemyscreen',
]);

const TIME = new Set([
  '现在几点', '现在几点钟', '现在几点了', '几点了', '几点', '现在什么时间', '现在时间',
  '现在几点几分', '现在的时间', 'whattimeisit', 'whatsthetime', 'whatisthetime',
  'currenttime', 'tellmethetime', 'whattimeisitnow', 'whatisthecurrenttime',
]);

const DATE = new Set([
  '今天几号', '今天多少号', '今天几月几号', '今天几月几日', '今天星期几', '今天周几',
  '今天礼拜几', '星期几', '周几', '今天日期', '今天的日期', '现在几号', '今天是几号',
  '这个月有多少天', '今年有多少天', 'whatsthedate', 'whatisthedate', 'whatdayisit',
  'whatdayisittoday', 'todaysdate', 'whatistodaysdate', 'whatdateisit',
]);

const SMALL_TALK_SETS: { intent: ChatIntent; set: Set<string> }[] = [
  { intent: 'time', set: TIME },
  { intent: 'date', set: DATE },
  { intent: 'identity', set: IDENTITY },
  { intent: 'capabilities', set: CAPABILITIES },
  { intent: 'thanks', set: THANKS },
  { intent: 'greeting', set: GREETINGS },
  { intent: 'ack', set: ACKS },
];

const hasPhrase = (set: Set<string>, normalised: string): boolean =>
  set.has(normalised) || set.has(stripParticles(normalised));

/**
 * The deterministic small-talk family only. Returns null for anything that is not one of
 * these families — including work orders and general questions.
 */
export function smallTalkDetailed(text: string): ChatIntent | null {
  const base = text.normalize('NFKC').trim().toLowerCase().replace(/[\s?？!！。.,，、~～…:：;；"'“”‘’()（）]+/g, '');
  if (base.length === 0 || base.length > 40) return null;
  const stripped = base.replace(/^(请问一下|请问|麻烦问一下|请告诉我|tellme|please)/, '');
  const candidates = [stripped, stripParticles(stripped)];
  for (const normalised of candidates) {
    if (!normalised) continue;
    for (const entry of SMALL_TALK_SETS) {
      if (hasPhrase(entry.set, normalised)) return entry.intent;
    }
  }
  return null;
}

/**
 * Historical API: the five deterministic families, with thanks folded into greeting and
 * bare acknowledgements still returning null (they only became a reply family with the
 * conversation router). `routeMessage` uses the detailed version.
 */
export function classifyChatIntent(text: string): ChatIntent | null {
  const detailed = smallTalkDetailed(text);
  if (detailed === 'thanks') return 'greeting';
  if (detailed === 'ack') return null;
  return detailed;
}

/* --------------------------------------------------------------- commands */

const STOP_WORDS = new Set(['停止', '停', '取消', '别做了', '停一下', '停止生成', '取消任务', 'stop', 'cancel', 'halt', 'abort']);
const CONTINUE_WORDS = new Set(['继续', '接着说', '然后呢', '继续吧', '往下', 'continue', 'goon', 'keepgoing', 'next']);
const RETRY_WORDS = new Set(['重试', '再试一次', '重新生成', '重新来', '再来一次', 'retry', 'tryagain', 'regenerate', 'doitagain']);

function commandOf(text: string): CommandId | null {
  const normalised = stripParticles(normaliseText(text));
  if (STOP_WORDS.has(normalised)) return 'stop';
  if (CONTINUE_WORDS.has(normalised)) return 'continue';
  if (RETRY_WORDS.has(normalised)) return 'retry';
  return null;
}

/* ------------------------------------------------------------------- help */

export interface HelpEntry {
  id: string;
  /** Normalised keywords/formats that identify the topic. */
  keywords: string[];
  /** Where "do it" lands (for the action chip). */
  action?: { id: string; kind: 'command' | 'panel' | 'route' | 'external'; labelKey: string };
  extraActions?: { id: string; kind: 'command' | 'panel' | 'route' | 'external'; labelKey: string }[];
}

/**
 * The product help index. Every answer is deterministic and carries an action so the
 * question can be finished in the conversation instead of "go to Settings and do X".
 * Keywords are matched as substrings of the normalised sentence, longest first.
 */
export const HELP_ENTRIES: HelpEntry[] = [
  {
    id: 'newChat',
    keywords: ['新建对话', '新对话', '新会话', 'newchat', 'newconversation'],
    action: { id: 'new-chat', kind: 'command', labelKey: 'chat.action.newChat' },
  },
  {
    id: 'openWeChat',
    keywords: ['打开微信', '开微信', '启动微信', '打开wechat', 'openwechat'],
    action: { id: 'open-app:wechat', kind: 'command', labelKey: 'chat.action.openWeChat' },
  },
  {
    id: 'openQQ',
    keywords: ['打开qq', '打开 qq', '启动qq', '开qq', 'openqq'],
    action: { id: 'open-app:qq', kind: 'command', labelKey: 'chat.action.openQQ' },
  },
  {
    id: 'briefing',
    keywords: ['新人须知', '新手指南', '新手须知', '第一次用', '初次使用', '刚开始用', '新用户须知', '我该知道什么', 'whatshouldiknow', 'newhere', 'firsttime', 'gettingstarted'],
  },
  {
    id: 'getStarted',
    keywords: ['怎么用', '如何使用', '怎么开始', '怎么派任务', '怎么用这个', 'howtouse', 'howdoistart', 'getstarted'],
  },
  {
    id: 'viewTasks',
    keywords: ['查看任务', '任务列表', '任务在哪', 'seetasks', 'viewtasks', 'tasklist'],
    action: { id: 'tasks', kind: 'panel', labelKey: 'chat.action.openTasks' },
  },
  {
    id: 'approve',
    keywords: ['怎么审批', '怎么批准', '怎么拒绝', '待审批', '审批在哪', 'howtoapprove', 'howtoapproveor', 'approvals'],
    action: { id: 'approvals', kind: 'panel', labelKey: 'chat.action.openApprovals' },
  },
  {
    id: 'rollback',
    keywords: ['怎么撤销', '怎么回滚', '撤销操作', '回滚', '如何撤销', 'howtorollback', 'howtoundo', 'rollback'],
    action: { id: 'tasks', kind: 'panel', labelKey: 'chat.action.openTasks' },
  },
  {
    id: 'stop',
    keywords: ['怎么停止', '怎么取消任务', '停止任务', '怎么中断', 'howtostop', 'howtocancel'],
  },
  {
    id: 'pauseEmployee',
    keywords: ['暂停员工', '怎么暂停', '恢复员工', '员工暂停', 'howtopauseanemployee', 'pauseemployee'],
    action: { id: 'agents', kind: 'route', labelKey: 'chat.action.openAgents' },
  },
  {
    id: 'hireEmployee',
    keywords: ['招聘员工', '招聘', '雇佣', '新建员工', '添加员工', 'hireemployee', 'hireanemployee', 'newemployee'],
    action: { id: 'agents', kind: 'route', labelKey: 'chat.action.openAgents' },
  },
  {
    id: 'permissions',
    keywords: ['给员工授权', '改权限', '调整权限', '权限管理', '授权员工', '员工状态', 'changepermissions', 'grantpermissions'],
    action: { id: 'agents', kind: 'route', labelKey: 'chat.action.openAgents' },
  },
  {
    id: 'memory',
    keywords: ['查看记忆', '删除记忆', '编辑记忆', '标记重要', '记忆管理', 'memory', 'viewmemory', 'deletememory'],
    action: { id: 'memory', kind: 'route', labelKey: 'chat.action.openMemory' },
  },
  {
    id: 'flows',
    keywords: ['创建flow', '创建自动化', '暂停flow', '恢复flow', '编辑flow', '删除flow', 'flow', 'runs', '自动化', '工作流'],
    action: { id: 'flows', kind: 'route', labelKey: 'chat.action.openFlows' },
  },
  {
    id: 'skills',
    keywords: ['安装技能', '卸载技能', '更新技能', '回滚技能', '导入技能', '发布技能', '技能', 'installskill', 'installskill', 'uninstallskill'],
    action: { id: 'skills', kind: 'route', labelKey: 'chat.action.openSkills' },
  },
  {
    id: 'connectGitHub',
    keywords: ['连接github', 'github连接', '绑定github', 'connectgithub', 'github'],
    action: { id: 'credentials', kind: 'panel', labelKey: 'chat.action.openCredentials' },
  },
  {
    id: 'connectGmail',
    keywords: ['连接gmail', 'gmail连接', '绑定gmail', 'connectgmail', 'gmail'],
    action: { id: 'credentials', kind: 'panel', labelKey: 'chat.action.openCredentials' },
  },
  {
    id: 'connectNotion',
    keywords: ['连接notion', 'notion连接', '绑定notion', 'connectnotion', 'notion'],
    action: { id: 'credentials', kind: 'panel', labelKey: 'chat.action.openCredentials' },
  },
  {
    id: 'connectQQ',
    keywords: ['连接qq', 'qq网关', 'onebot', 'napcat', '连接 qq', 'qq 网关', 'connectqq', 'onebot'],
    action: { id: 'credentials', kind: 'panel', labelKey: 'chat.action.openCredentials' },
  },
  {
    id: 'connectGitea',
    keywords: ['连接gitea', 'gitea', 'connectgitea', '自托管服务', '连接自托管', 'selfhosted'],
    action: { id: 'credentials', kind: 'panel', labelKey: 'chat.action.openCredentials' },
  },
  {
    id: 'credentials',
    keywords: ['撤销凭证', '收紧权限', '轮换令牌', '查看凭证', '凭证过期', '凭证', 'credential', 'revokecredential', 'rotate'],
    action: { id: 'credentials', kind: 'panel', labelKey: 'chat.action.openCredentials' },
  },
  {
    id: 'switchMode',
    keywords: ['切换模式', '简单模式', '专业模式', '标准模式', '怎么切换简单', '怎么切换专业', 'switchmode', 'switch mode', 'switch modes', 'simplemode', 'promode'],
  },
  {
    id: 'theme',
    keywords: ['切换主题', '深浅色', '深色模式', '浅色模式', '切换深色', '切换浅色', 'changetheme', 'change theme', 'change themes', 'switchtheme', 'switch theme', 'switch themes', 'darkmode', 'lightmode', 'theme', 'themes'],
  },
  {
    id: 'language',
    keywords: ['切换语言', '换语言', '改成中文', '改成英文', '界面语言', 'changelanguage', 'change language', 'switchlanguage', 'switch language', 'language', 'languages'],
  },
  {
    id: 'shortcuts',
    keywords: ['修改快捷键', '查看快捷键', '快捷键冲突', '快捷键', 'hotkey', 'shortcut', 'keyboardshortcut'],
    action: { id: 'settings:shortcuts', kind: 'panel', labelKey: 'chat.action.openShortcuts' },
  },
  {
    id: 'autostart',
    keywords: ['开机自启', '开机启动', '自动启动', 'startup', 'autostart', 'launchatlogin'],
    action: { id: 'settings:workspace', kind: 'panel', labelKey: 'chat.action.openWorkspaceSettings' },
  },
  {
    id: 'notifications',
    keywords: ['查看通知', '免打扰', '通知中心', '通知设置', 'notifications', 'donotdisturb', 'dnd'],
    action: { id: 'settings:notifications', kind: 'panel', labelKey: 'chat.action.openNotificationSettings' },
  },
  {
    id: 'backup',
    keywords: ['怎么备份', '恢复备份', '备份', 'backup', 'restorebackup'],
    action: { id: 'settings:backup', kind: 'panel', labelKey: 'chat.action.openBackupSettings' },
  },
  {
    id: 'exportData',
    keywords: ['导出数据', '导入数据', '导出', '导入', 'exportdata', 'importdata', 'export'],
    action: { id: 'settings:backup', kind: 'panel', labelKey: 'chat.action.openBackupSettings' },
  },
  {
    id: 'resetWorkspace',
    keywords: ['重置工作区', '重置设置', '恢复默认设置', '重置', 'resetworkspace', 'reset'],
    action: { id: 'settings:privacy', kind: 'panel', labelKey: 'chat.action.openPrivacySettings' },
  },
  {
    id: 'replayOnboarding',
    keywords: ['重播引导', '重新观看引导', '再看一次引导', 'replayonboarding', 'watchintroagain'],
    action: { id: 'replay-onboarding', kind: 'command', labelKey: 'chat.action.replayOnboarding' },
  },
  {
    id: 'search',
    keywords: ['打开全局搜索', '全局搜索', '搜索', 'globalsearch', 'globalsearch', 'search', 'commandpalette', '命令面板'],
    action: { id: 'open-search', kind: 'command', labelKey: 'chat.action.openSearch' },
  },
  {
    id: 'sessions',
    keywords: ['切换会话', '重命名会话', '归档会话', '删除会话', '搜索会话', '会话', 'sessions', 'renamesession', 'archivesession'],
    action: { id: 'history', kind: 'route', labelKey: 'chat.action.openHistory' },
  },
  {
    id: 'history',
    keywords: ['查看历史', '历史记录', '对话历史', 'history', 'conversationhistory'],
    action: { id: 'history', kind: 'route', labelKey: 'chat.action.openHistory' },
  },
  {
    id: 'mini',
    keywords: ['唤起小窗', '小窗', '迷你窗', '置顶小窗', '展开小窗', 'miniwindow', 'openmini', 'mini'],
    action: { id: 'show-mini', kind: 'command', labelKey: 'chat.action.showMini' },
  },
  {
    id: 'window',
    keywords: ['关闭到托盘', '最小化', '退出', 'tray', 'minimize', 'closewindow', 'quitapp'],
  },
  {
    id: 'models',
    keywords: ['调整模型', '配置模型', '切换模型', '模型设置', 'modesettings', 'setmodel', 'configuremodel'],
    action: { id: 'settings:models', kind: 'panel', labelKey: 'chat.action.openModelSettings' },
  },
  {
    id: 'privacy',
    keywords: ['关闭网络出口', '关闭感知', '查看权限', '隐私', '数据安全', 'privacy', 'networkegress', 'permissions', 'egress'],
    action: { id: 'settings:privacy', kind: 'panel', labelKey: 'chat.action.openPrivacySettings' },
  },
];

/* ----------------------------------------------------------------- status */

export interface StatusEntry {
  id: StatusId;
  keywords: string[];
}

/** Longest matched keyword wins, so "哪些任务在跑" beats "任务". */
export const STATUS_ENTRIES: StatusEntry[] = [
  { id: 'runningTasks', keywords: ['哪些任务在跑', '哪些任务在运行', '任务在跑', '运行中的任务', 'runningtasks', 'tasksrunning'] },
  { id: 'approvals', keywords: ['我的审批', '审批有几条', '有没有待批', '待批', '等待审批', '审批', 'pendingapprovals', 'approvals'] },
  { id: 'employees', keywords: ['我的员工在干什么', '员工在干什么', '哪个员工在工作', '哪个员工空闲', '哪个员工暂停', '哪个员工离线', '员工状态', 'employees', 'whoisworking'] },
  { id: 'connectors', keywords: ['我的连接状态', '连接状态', '哪些服务已连接', '哪些服务过期', '令牌快过期', '连接器', 'connections', 'connectors', 'connectorstatus'] },
  { id: 'memory', keywords: ['我的记忆里有什么', '记忆里有什么', '你记得什么', '记住了什么', 'memory', 'whatdoyouremember'] },
  { id: 'settings', keywords: ['我的设置是什么', '当前模式', '当前语言', '当前主题', '当前快捷键', 'mysettings', 'currentmode', 'currentlanguage', 'currenttheme', 'currentshortcut'] },
  { id: 'version', keywords: ['我的版本', '版本是什么', '有没有更新', 'version', 'updatesavailable', 'whatversion'] },
  { id: 'storage', keywords: ['存储用了多少', 'localstorage用了多少', '用了多少存储', 'storagesize', 'localstorageusage'] },
  { id: 'dataLocation', keywords: ['我的数据存在哪里', '数据存在哪里', '数据在哪', 'whereismydata', 'datalocation'] },
  { id: 'audit', keywords: ['我的审计有多少条', '审计有多少条', '审计记录', 'auditcount', 'howmanyaudit'] },
  { id: 'errors', keywords: ['有没有错误', '有没有告警', '有没有报错', 'anyerrors', 'anyalerts', 'errors'] },
  { id: 'backups', keywords: ['我的备份在哪里', '备份在哪里', '最近备份', 'wherearemybackups'] },
  { id: 'diagnostics', keywords: ['我的日志在哪里', '我的诊断包在哪里', '日志在哪里', '诊断包', 'wherearethelogs', 'diagnostics'] },
  { id: 'lastTask', keywords: ['上一个任务是什么', '上一个任务', '上个任务', 'lasttask', 'previoustask'] },
  { id: 'tasks', keywords: ['我的任务有哪些', '哪些任务完成了', '哪些任务失败了', '任务', 'mytasks', 'taskstatus', 'tasks'] },
];

/* --------------------------------------------------------- intent keywords */

const ANSWER_OPENERS = [
  '写', '翻译', '解释', '总结', '概括', '润色', '改写', '计算', '算一下', '比较', '推荐', '分析', '建议',
  '举例', '列出', '创作', '起草', '什么是', '什么意思', '介绍一下',
  'write', 'translate', 'explain', 'summarise', 'summarize', 'compare', 'recommend', 'calculate', 'define',
  'draft', 'outline', 'rewrite', 'polish',
];
const QUESTION_MARKERS = [
  '什么', '为什么', '怎么', '如何', '哪', '谁', '几', '多少', '吗', '呢', '是不是', '能不能', '可不可以',
  '有没有', '能否', '是否', '请问', '什么意思',
];
const REQUEST_MARKERS = ['帮我', '请帮我', '请', '替我', '给我', '能不能帮我', '能帮我', '可以帮我', '可不可以帮我'];
const ACTION_VERBS = [
  '整理', '清理', '审查', '合并', '发送', '发给', '发邮件', '删除', '创建', '新建', '部署', '备份', '恢复', '安装',
  '卸载', '连接', '断开', '授权', '撤销', '轮换', '暂停', '停止', '重试', '回滚', '拉取', '推送', '同步', '提醒',
  '安排会议', '读取', '写入', '下载', '上传', '运行', '执行', '导出', '导入', '归档', '重启', '启动', '关闭',
  '招聘', '雇佣', '解雇', '修改', '编辑', '检查',
  'review', 'tidy', 'clean', 'send', 'email', 'delete', 'create', 'deploy', 'backup', 'restore', 'install',
  'uninstall', 'connect', 'disconnect', 'revoke', 'pause', 'stop', 'retry', 'rollback', 'pull', 'push', 'sync',
  'remind', 'schedule', 'run', 'execute', 'export', 'import', 'archive', 'restart', 'start', 'update', 'upgrade',
  'merge', 'publish', 'upload', 'download', 'edit', 'modify',
];
const ENGLISH_QUESTION = ['what', 'why', 'how', 'who', 'which', 'when', 'where', 'does', 'is', 'are', 'can', 'should', 'mean'];
const ENGLISH_REQUEST_MARKERS = ['please', 'helpme', 'canyou', 'couldyou', 'wouldyou'];

const anyMarker = (raw: string, markers: string[]): boolean => markers.some((marker) => containsKeyword(raw, marker));

/** Any intent's own keyword (zh substring / en word) — the existing planner vocabulary. */
function intentKeywordMatch(raw: string): boolean {
  for (const intent of INTENTS) {
    for (const keyword of intent.keywords) {
      if (containsKeyword(raw, keyword)) return true;
    }
  }
  return false;
}

/** Which deterministic small-talk family (if any) this is. Exported for the tests. */
export function smallTalkOf(text: string): ChatIntent | null {
  return classifyChatIntent(text);
}


/* ------------------------------------------------------- local assistant */

const NEXT_STEP_PHRASES = [
  '下一步', '接下来做什么', '接下来该做什么', '接下来干什么', '接下来该干什么', '接下来要做什么',
  '该做什么', '该干什么', '先做什么', '先干什么', '我该做什么', '我该干什么', '优先做什么', '最该做什么',
  'what should i do', 'whats next', "what's next", 'next step', 'next steps', 'what do i do next',
];

const BRIEFING_PHRASES = [
  '今日简报', '工作简报', '每日简报', '今日概览', '工作概览', '今日总结', '今日回顾', '今日待办',
  '今天有什么要处理', '今天要处理什么', '有什么要处理', '有什么待处理', '汇报一下', '工作汇报',
  'daily brief', 'brief me', 'whats on my plate', "what's on my plate", 'catch me up',
  'overview of today', 'give me a briefing',
];

const WRITE_GUARD = /(写|撰写|生成|制作|发一?份|发送|导出|\bwrite\b|\bgenerate\b|\bcreate\b|\bsend\b|\bexport\b)/i;
const WORK_CONTEXT = /(任务|计划|审批|消息|发送|发出去|通过|执行|qq|微信|notion|邮件|失败|拦截|拦截|权限|红线|失败|blocked|approval|approve|failed|waiting|stuck|paused|not sent|denied|red line|todo|work)/i;

/**
 * The on-device assistant's deterministic intents. Kept pure here so the router tests
 * can pin the whole shape without touching the store. Returns null when the sentence
 * is not one of these (it then falls through to status/help/question/task routing).
 */
export function localAssistantOf(text: string): RouteRef | null {
  const raw = text.trim();
  if (!raw) return null;
  const lowered = raw.toLowerCase();

  if (NEXT_STEP_PHRASES.some((phrase) => lowered.includes(phrase)) && !WRITE_GUARD.test(raw)) {
    return { kind: 'nextStep' };
  }

  if (BRIEFING_PHRASES.some((phrase) => lowered.includes(phrase)) && !WRITE_GUARD.test(raw)) {
    return { kind: 'briefing' };
  }

  const why =
    /(为什么|为何|why)/i.test(raw) &&
    WORK_CONTEXT.test(raw) &&
    /(审批|批准|拦截|被拦|拦下|失败|没发|没发送|没有发|发不出去|卡住|等待|在等|待确认|待审批|暂停|红线|权限|没执行|不能发|没动|blocked|approval|approve|failed|waiting|stuck|paused|not sent|didn't send|denied|red line)/i.test(raw);
  const whyShort = /(为什么|为何|why)\s*((没|不|要|被|需要|卡|停|等|还)|does|is|was|did)/i.test(raw) && WORK_CONTEXT.test(raw);
  const whyLast = /(刚才|刚刚|这个任务|这个计划|这条消息|上一个任务|上一个|最近的任务|last task|this task|that task)/i.test(raw) && /(为什么|为何|why|怎么样|怎么了|进展|状态|卡在|进度|progress)/i.test(raw);
  const progress = /(进展如何|怎么样了|现在什么情况|怎么回事|卡在哪|how is it going|how did it go)/i.test(raw) && WORK_CONTEXT.test(raw);
  if (why || whyShort || whyLast || progress) return { kind: 'explain' };

  const findMatch =
    /(?:^|[\s，,]|帮我|请|麻烦)\s*(?:找一下|找找|搜一下|搜一搜|搜索一下|搜索|查找一下|查找|查一查|find|search(?:\s+for)?|look\s+for)\s*(.*)$/i.exec(raw);
  // “搜索 Notion：…” / “search notion for …” are real Notion work, not a local-history search.
  if (findMatch && detectIntent(raw).intent.id !== 'searchNotion') {
    let query = findMatch[1] ?? '';
    query = query
      .replace(/^[关于有关\s]+/, '')
      .replace(/(的记录|的内容|相关记录|相关内容|相关资料|的资料|的信息|信息|记录|内容|一下|吧|呢|吗|啊)+[?？。.!！]*$/, '')
      .replace(/[?？。.!！]+$/, '')
      .trim();
    return { kind: 'find', query };
  }
  return null;
}



/* ------------------------------------------------------- follow-up ("它呢") */

/**
 * A short pronoun question about the last thing we talked about. Deliberately narrow:
 * only pronoun + short status endings, so real work orders still go to the planner and
 * explicit questions (“这个任务为什么需要审批”) still go through the explain path.
 */
export function followUpOf(text: string): RouteRef | null {
  const raw = text.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
  if (!raw) return null;
  // Short pronoun questions only: “这个任务怎么样了” stays an explicit explain question.
  const zhWithNoun =
    /^(?:那|那么|还有|顺便)?\s*(?:它|这个|那个|这条|那条|刚才那个|上一个)(?:的)?(?:任务|计划|审批|消息|issue|工单)?\s*呢[？?。!！\s]*$/;
  const zhPronounStatus =
    /^(?:那|那么|还有|顺便)?\s*(?:它|这个|那个|这条|那条|刚才那个|上一个)\s*(?:怎么样了|怎么样|怎么了|还好吗|如何|咋样|什么情况|什么状态|现在呢)[？?。!！\s]*$/;
  const zhState =
    /^(?:那|那么)?\s*(?:它|这个|那个|这条|那条)(?:的)?(?:状态|情况|进度)(?:如何|怎么样|呢|现在呢|如何了)[？?。!！\s]*$/;
  if (zhWithNoun.test(raw) || zhPronounStatus.test(raw) || zhState.test(raw)) return { kind: 'followUp' };
  const en =
    /^(?:and\s+)?(?:what\s+about\s+it|how\s+about\s+it|how\s+is\s+it(?:\s+going)?|what\s+happened\s+to\s+it|what(?:'s|\s+is)\s+its?\s+status|and\s+it)\s*[?.!]*$/i;
  if (en.test(raw)) return { kind: 'followUp' };
  return null;
}


/* ------------------------------------------------------- shortcut commands */

/**
 * “保存为快捷指令 检查发布：看看 …，然后关闭 …” (also “save shortcut Name: prompt”).
 * Missing name/prompt returns empty fields so the store can show usage instead of saving.
 */
export function saveShortcutOf(text: string): RouteRef | null {
  const raw = text.trim();
  const zh = /^(?:请|麻烦)?\s*(?:帮我)?\s*(?:把)?\s*(?:保存|存)(?:成|为|做)?\s*(?:一个)?\s*(?:快捷指令|快捷方式|工作流模板|快捷短语|模板)\s*[：:]?\s*([\s\S]*)$/.exec(raw);
  const en = /^(?:please\s+)?save\s+(?:this\s+)?(?:as\s+)?(?:a\s+)?(?:shortcut|quick command|workflow template)\s*[:,\-]?\s*([\s\S]*)$/i.exec(raw);
  const rest = zh?.[1] ?? en?.[1];
  if (rest === undefined) return null;
  const split = /^[「『"“']?([^」』"”'：:=]{1,60}?)[」』"”']?\s*(?:=>|->|=|：|:)\s*([\s\S]+)$/.exec(rest.trim());
  if (!split) return { kind: 'saveShortcut', name: '', prompt: '' };
  return { kind: 'saveShortcut', name: (split[1] ?? '').trim(), prompt: (split[2] ?? '').trim() };
}

/* ------------------------------------------------------- memory commands */

const MEMORY_NEGATIVE = /^(?:了|过|吗|呢|什么|啥|没)/;

/**
 * “记住：…” / “Remember: …” and “还记得关于…吗” / “do you remember about …”.
 * Explicit memory commands are checked before the help index so that
 * “记住：打开微信怎么用” stores a note instead of returning the WeChat help entry.
 */
export function memoryCommandOf(text: string): RouteRef | null {
  const raw = text.trim();
  if (!raw) return null;
  const rememberZh = /^(?:请|麻烦)?\s*(?:你)?\s*(?:帮我)?\s*记住(?!了|过|吗|呢|什么|啥|没)(?:一下)?\s*[：:，,]?\s*(.*)$/.exec(raw);
  if (rememberZh) return { kind: 'remember', content: (rememberZh[1] ?? '').trim() };
  const rememberEn = /^(?:please\s+)?remember(?!\s+(?:what|anything|how|when|where|why|about)\b)(?:\s+that)?\s*[:,\-]?\s*(.+)$/i.exec(raw);
  if (rememberEn) return { kind: 'remember', content: (rememberEn[1] ?? '').trim() };
  if (/^记住(?:了|过)/.test(raw)) return null;

  const recallPatterns: RegExp[] = [
    /(?:你还?|你)?(?:记得|记不记得|回忆一下|回忆|想起)\s*(?:关于|有关)\s*(.+)$/,
    /记忆里?(?:关于|有关)\s*(.+)$/,
    /(?:do\s+you\s+)?remember\s+about\s+(.+)$/i,
    /(?:recall|what\s+do\s+you\s+remember)\s+about\s+(.+)$/i,
    /^回忆(?:一下)?\s*[：:，,]?\s*(.*)$/,
  ];
  for (const pattern of recallPatterns) {
    const match = pattern.exec(raw);
    if (!match) continue;
    let query = (match[1] ?? '').trim();
    for (let pass = 0; pass < 3; pass += 1) {
      query = query
        .replace(/[?？。.!！]+$/g, '')
        .replace(/(吗|呢|吧|啊)$/u, '')
        .replace(/(这件事|的事|的事情|的内容|的信息|相关信息|相关的?记忆)$/u, '')
        .trim();
    }
    if (query === '' && !/^回忆/.test(raw)) continue;
    return { kind: 'recall', query };
  }
  return null;
}

/** Route a message. Pure: no store, no side effects. */
export function routeMessage(text: string): RouteRef {
  const raw = text.trim();
  if (!raw) return { kind: 'task' };

  const command = commandOf(raw);
  if (command) return { kind: 'command', id: command };

  const small = smallTalkDetailed(raw);
  if (small) return { kind: small };

  const memoryCommand = memoryCommandOf(raw);
  if (memoryCommand) return memoryCommand;

  const saveShortcut = saveShortcutOf(raw);
  if (saveShortcut) return saveShortcut;

  const followUp = followUpOf(raw);
  if (followUp) return followUp;

  const normalised = normaliseText(raw);

  // Product-help index: only question-shaped sentences ("how do I…", "怎么…", "…吗"),
  // never a bare work order that happens to contain the word "backup" or "search".
  const looksLikeHelp = /怎么|如何|怎样|吗|？|\?|\bhow\b|\bwhere\b|\bwhat\b|\bcan i\b|\bdo i\b/i.test(raw) || /howto|howdoi|howcan|howdo|getstarted|新人须知|新手指南|新手须知|第一次用|初次使用|newhere|firsttime|打开微信|开微信|启动微信|openwechat|打开qq|开qq|启动qq|openqq/.test(normalised);
  if (looksLikeHelp) {
    let bestHelp: HelpEntry | null = null;
    let bestHelpLen = 0;
    for (const entry of HELP_ENTRIES) {
      for (const keyword of entry.keywords) {
        if (keyword.length > bestHelpLen && containsKeyword(raw, keyword)) {
          bestHelp = entry;
          bestHelpLen = keyword.length;
        }
      }
    }
    if (bestHelp) return { kind: 'help', id: bestHelp.id };
  }

  // Local assistant intents (briefing / next step / why / find) win over the coarser
  // status keywords: “为什么需要审批” must explain, not dump every approval.
  const local = localAssistantOf(raw);
  if (local) return local;

  // Status queries: longest keyword wins (word-boundary safe for latin keywords).
  let bestStatus: StatusEntry | null = null;
  let bestStatusLen = 0;
  for (const entry of STATUS_ENTRIES) {
    for (const keyword of entry.keywords) {
      if (keyword.length > bestStatusLen && containsKeyword(raw, keyword)) {
        bestStatus = entry;
        bestStatusLen = keyword.length;
      }
    }
  }
  if (bestStatus) return { kind: 'status', id: bestStatus.id };

  const hasQuestionWord = anyMarker(raw, QUESTION_MARKERS) || anyMarker(raw, ENGLISH_QUESTION) || /[?？]\s*$/.test(raw);
  const action = anyMarker(raw, ACTION_VERBS) || intentKeywordMatch(raw);

  // "帮我看看邮件怎么整理" — reads like a question and a request at once. Ask instead of guessing.
  if (
    hasQuestionWord &&
    anyMarker(raw, REQUEST_MARKERS) &&
    (action || raw.includes('怎么') || raw.includes('如何'))
  ) {
    return { kind: 'ambiguous' };
  }
  if (action && !hasQuestionWord) return { kind: 'task' };
  if (hasQuestionWord && !action) return { kind: 'question' };
  if (hasQuestionWord && action) return { kind: 'ambiguous' };
  if (anyMarker(raw, ANSWER_OPENERS)) return { kind: 'question' };
  // No question shape at all: legacy behaviour — it is a work order for the planner
  // (which still prefers the deterministic fallback for nonsense prompts).
  return { kind: 'task' };
}
