/**
 * Intent catalogue — the local "brain" of the build.
 *
 * Omni V1 ships a tiny on-device model; this build additionally ships a
 * deterministic planner so the whole product is demonstrable with zero network
 * access and zero token cost (the product's core promise, §1.2). The planner is
 * language-free: it emits intent ids and translation keys, never sentences, so
 * every surface can localise without a second pass.
 *
 * `ModelProvider` is the seam where a real llama.cpp / Ollama / cloud adapter
 * plugs in later (see docs/ARCHITECTURE.md §Model providers).
 */
import type { ConnectorService, LocalAttachmentMeta } from '../types';

export interface IntentStepTemplate {
  titleKey: string;
  service: ConnectorService;
  action: string;
  tool: string;
  /** Static params; `{{repo}}`-style tokens resolved by the planner. */
  params: Record<string, unknown>;
}

export interface IntentDef {
  id: string;
  titleKey: string;
  /** Bilingual keyword triggers; scoring is order-independent. */
  keywords: string[];
  /**
   * Optional structural matchers for commands whose meaning depends on word order or a
   * number (e.g. “关闭 X 的 issue #71”). A match adds a strong score so a specific
   * action wins over generic keywords like “issue”.
   */
  patterns?: RegExp[];
  steps: IntentStepTemplate[];
  suggestionKey?: string;
  /** Eligible for the "what can you do?" card on the first screen. */
  featured?: boolean;
  /** What kind of work it is — the card takes at most one of each. */
  category?: 'read' | 'write' | 'generate' | 'system';
  /** Connections this intent cannot run without. Empty/undefined means pure local. */
  requires?: string[];
}

const REPO = 'acme/omni-web';

export const INTENTS: IntentDef[] = [
  {
    id: 'giteaCloseIssue',
    category: 'write',
    requires: ['gitea'],
    titleKey: 'intent.giteaCloseIssue.title',
    keywords: ['关闭 gitea', 'gitea 关闭', 'gitea close', 'gitea关闭issue', '关闭 gitea issue', 'gitea 的 issue', '的 issue', '关闭 issue', 'close issue'],
    patterns: [
      /(?:关闭|close)\s*(?:gitea|自托管).{0,30}(?:issue|工单|#\d+)/i,
      /gitea.{0,24}(?:关闭|close).{0,24}(?:issue|工单|#\d+)/i,
      /(?:关闭|close).{0,30}gitea.{0,24}(?:issue|工单|#\d+)/i,
    ],
    steps: [
      {
        titleKey: 'step.giteaCloseIssue.repo',
        service: 'gitea',
        action: 'repo.read',
        tool: 'gitea.repo.read',
        params: { repo: 'acme/omni-web' },
      },
      {
        titleKey: 'step.giteaCloseIssue.close',
        service: 'gitea',
        action: 'issue.close',
        tool: 'gitea.issue.close',
        params: { repo: 'acme/omni-web', number: 1 },
      },
    ],
  },
  {
    id: 'giteaIssues',
    category: 'read',
    requires: ['gitea'],
    titleKey: 'intent.giteaIssues.title',
    keywords: ['gitea issue', 'gitea issues', 'gitea 工单', 'gitea 的 issue', 'gitea 里的 issue', 'gitea 议题', 'gitea 列表', '的 issue'],
    patterns: [/gitea.{0,30}(?:issue|issues|工单|议题)/i],
    steps: [
      {
        titleKey: 'step.giteaIssues.repo',
        service: 'gitea',
        action: 'repo.read',
        tool: 'gitea.repo.read',
        params: { repo: 'acme/omni-web' },
      },
      {
        titleKey: 'step.giteaIssues.list',
        service: 'gitea',
        action: 'issue.list',
        tool: 'gitea.issue.list',
        params: { repo: 'acme/omni-web', state: 'open', count: 20 },
      },
    ],
  },
  {
    id: 'mergePr',
    category: 'write',
    requires: ['github'],
    titleKey: 'intent.mergePr.title',
    keywords: ['合并 pr', '合并pr', 'merge pr', 'merge pull request', '合并 pull request', '合并请求', 'pr 合并', '把 pr 合并', '合入', 'merge the pull request', '合并代码'],
    patterns: [
      /(?:合并|合入|merge).{0,24}(?:pr|pull request|#\d+)/i,
      /(?:pr|pull request)\s*#?\d+.{0,12}(?:合并|合入|merge)/i,
    ],
    steps: [
      {
        titleKey: 'step.mergePr.repo',
        service: 'github',
        action: 'repo.read',
        tool: 'github.repo.read',
        params: { repo: 'acme/omni-web' },
      },
      {
        titleKey: 'step.mergePr.merge',
        service: 'github',
        action: 'pr.merge',
        tool: 'github.pr.merge',
        params: { repo: 'acme/omni-web', number: 73, merge_method: 'merge' },
      },
    ],
  },
  {
    id: 'reviewPr',
    featured: true,
    category: 'read',
    requires: ['github'],
    titleKey: 'intent.reviewPr.title',
    suggestionKey: 'intent.reviewPr.suggestion',
    keywords: ['review', 'pr', 'pull request', 'pull-request', 'code review', '审查', '代码审查', '合并请求', '评审', '代码', '审一下'],
    steps: [
      {
        titleKey: 'step.reviewPr.fetch',
        service: 'github',
        action: 'pr.list',
        tool: 'github.pr.list',
        params: { repo: REPO, state: 'open', limit: 3 },
      },
      {
        titleKey: 'step.reviewPr.analyse',
        service: 'github',
        action: 'pr.diff',
        tool: 'github.pr.diff',
        params: { repo: REPO, files: 14, lines: 412 },
      },
      {
        titleKey: 'step.reviewPr.comment',
        service: 'github',
        action: 'pr.review',
        tool: 'github.pr.review',
        params: { repo: REPO, verdict: 'request-changes', count: 3, findings: 6 },
      },
    ],
  },
  {
    id: 'listIssues',
    category: 'read',
    requires: ['github'],
    titleKey: 'intent.listIssues.title',
    keywords: ['issue列表', 'issue 列表', '看issue', '看 issue', '看看issue', '看看 issue', '列出issue', '列出 issue', '有哪些issue', '有哪些 issue', '查issue', '查 issue', 'issue有哪些', '的issue', '的 issue', 'issue 情况', 'list issues', 'what issues', 'show issues', 'view issues'],
    patterns: [/(?:看|查|列出|列一下|显示|展示|有哪些|what|list|show|view).{0,30}(?:issue|issues|工单)/i],
    steps: [
      {
        titleKey: 'step.listIssues.repo',
        service: 'github',
        action: 'repo.read',
        tool: 'github.repo.read',
        params: { repo: 'acme/omni-web' },
      },
      {
        titleKey: 'step.listIssues.list',
        service: 'github',
        action: 'issue.list',
        tool: 'github.issue.list',
        params: { repo: 'acme/omni-web', state: 'open', count: 10 },
      },
    ],
  },
  {
    id: 'createIssue',
    category: 'write',
    requires: ['github'],
    titleKey: 'intent.createIssue.title',
    keywords: ['提issue', '提 issue', '提个issue', '提个 issue', '提一个issue', '提一个 issue', '新建issue', '新建 issue', '创建issue', '创建 issue', '开issue', '开个issue', '开个 issue', '提交issue', '提交 issue', '报bug', '报个bug', '反馈bug', 'create issue', 'create an issue', 'open an issue', 'file an issue', 'new issue', 'new github issue'],
    patterns: [
      /(?:提(?:一?个?)?|新建|创建|开(?:个|一?个)?|提交|create|open|file|new|raise)\s*(?:a\s+|an\s+|the\s+)?(?:github\s+)?issue\b/i,
      /(?:提|报|反馈)(?:一?个?)?\s*bug\b/i,
    ],
    steps: [
      {
        titleKey: 'step.createIssue.repo',
        service: 'github',
        action: 'repo.read',
        tool: 'github.repo.read',
        params: { repo: 'acme/omni-web' },
      },
      {
        titleKey: 'step.createIssue.create',
        service: 'github',
        action: 'issue.create',
        tool: 'github.issue.create',
        params: { repo: 'acme/omni-web', title: '', body: '' },
      },
    ],
  },
  {
    id: 'commentIssue',
    category: 'write',
    requires: ['github'],
    titleKey: 'intent.commentIssue.title',
    keywords: ['issue评论', 'issue 评论', '评论issue', '评论 issue', '评论：', '评论:', '评论内容', 'comment on', 'comment issue', 'comment an issue', 'reply to issue'],
    patterns: [
      /(?:评论|留言|回复|comment|reply).{0,40}(?:issue|#)\s*#?\d+/i,
      /(?:issue|#)\s*#?\d+.{0,20}(?:评论|comment)/i,
      /(?:comment|reply)\s+on\s+[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i,
      /(?:评论|回复).{0,30}[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/,
    ],
    steps: [
      {
        titleKey: 'step.commentIssue.repo',
        service: 'github',
        action: 'repo.read',
        tool: 'github.repo.read',
        params: { repo: 'acme/omni-web' },
      },
      {
        titleKey: 'step.commentIssue.comment',
        service: 'github',
        action: 'issue.comment',
        tool: 'github.issue.comment',
        params: { repo: 'acme/omni-web', number: 71, body: '' },
      },
    ],
  },
  {
    id: 'closeIssue',
    category: 'write',
    requires: ['github'],
    titleKey: 'intent.closeIssue.title',
    keywords: ['关闭issue', '关闭 issue', '关掉issue', '关掉 issue', '关闭工单', '关闭这个issue', '关闭这个 issue', '关issue', 'close issue', 'close an issue', 'close the issue', 'close this issue', 'resolve issue'],
    patterns: [
      /(?:关闭|关掉|关了|close|resolve).{0,40}(?:issue|#\s*\d+)/i,
      /(?:issue|#\s*\d+).{0,20}(?:关闭|关掉|close)/i,
    ],
    steps: [
      {
        titleKey: 'step.closeIssue.repo',
        service: 'github',
        action: 'repo.read',
        tool: 'github.repo.read',
        params: { repo: 'acme/omni-web' },
      },
      {
        titleKey: 'step.closeIssue.close',
        service: 'github',
        action: 'issue.close',
        tool: 'github.issue.close',
        params: { repo: 'acme/omni-web', number: 71, state_reason: 'completed' },
      },
    ],
  },
  {
    id: 'labelIssue',
    category: 'write',
    requires: ['github'],
    titleKey: 'intent.labelIssue.title',
    keywords: ['加标签', '打标签', '贴标签', '加个标签', '加一个标签', 'issue标签', 'issue 标签', '标签：', '标签:', 'label issue', 'add label', 'add labels', 'label it', 'tag issue', 'add tags', 'tags：', 'tags:'],
    patterns: [
      /(?:加|打|贴|添加|加上|设置|add|apply|put).{0,20}(?:标签|labels?|tags?)/i,
      /(?:标签|labels?|tags?)\s*[：:]/i,
    ],
    steps: [
      {
        titleKey: 'step.labelIssue.repo',
        service: 'github',
        action: 'repo.read',
        tool: 'github.repo.read',
        params: { repo: 'acme/omni-web' },
      },
      {
        titleKey: 'step.labelIssue.label',
        service: 'github',
        action: 'issue.label',
        tool: 'github.issue.label',
        params: { repo: 'acme/omni-web', number: 71, labels: '' },
      },
    ],
  },
  {
    id: 'triageIssues',
    featured: true,
    category: 'read',
    requires: ['github'],
    titleKey: 'intent.triageIssues.title',
    suggestionKey: 'intent.triageIssues.suggestion',
    keywords: ['issue', 'triage issue', 'bug', 'backlog', '问题', '工单', '分诊', '缺陷'],
    steps: [
      {
        titleKey: 'step.triageIssues.fetch',
        service: 'github',
        action: 'issue.list',
        tool: 'github.issue.list',
        params: { repo: REPO, state: 'open', limit: 24 },
      },
      {
        titleKey: 'step.triageIssues.label',
        service: 'github',
        action: 'issue.label',
        tool: 'github.issue.label',
        params: { repo: REPO, count: 24, labels: 'bug,needs-repro,p1' },
      },
      {
        titleKey: 'step.triageIssues.comment',
        service: 'github',
        action: 'issue.comment',
        tool: 'github.issue.comment',
        params: { repo: REPO, count: 4, template: 'triage-followup' },
      },
    ],
  },
  {
    id: 'triageInbox',
    featured: true,
    category: 'write',
    requires: ['gmail'],
    titleKey: 'intent.triageInbox.title',
    suggestionKey: 'intent.triageInbox.suggestion',
    keywords: ['inbox', 'email', 'mail', 'triage email', '邮件', '收件箱', '邮箱', '整理邮件'],
    steps: [
      {
        titleKey: 'step.triageInbox.fetch',
        service: 'gmail',
        action: 'mail.list',
        tool: 'gmail.messages.list',
        params: { query: 'is:unread newer_than:7d', count: 58 },
      },
      {
        titleKey: 'step.triageInbox.label',
        service: 'gmail',
        action: 'mail.label',
        tool: 'gmail.messages.modify',
        params: { count: 58, labels: 'Omni/Needs Reply,Omni/FYI,Omni/Archive' },
      },
      {
        titleKey: 'step.triageInbox.archive',
        service: 'gmail',
        action: 'mail.archive',
        tool: 'gmail.messages.batchModify',
        params: { count: 31, archive: true },
      },
      {
        titleKey: 'step.triageInbox.draft',
        service: 'gmail',
        action: 'mail.draft',
        tool: 'gmail.drafts.create',
        params: { count: 6, style: 'concise' },
      },
      {
        titleKey: 'step.triageInbox.send',
        service: 'gmail',
        action: 'mail.send',
        tool: 'gmail.messages.send',
        params: { count: 6, recipients: 6, dryRun: true },
      },
    ],
  },
  {
    id: 'weeklyReport',
    featured: true,
    category: 'generate',
    requires: ['gmail'],
    titleKey: 'intent.weeklyReport.title',
    suggestionKey: 'intent.weeklyReport.suggestion',
    keywords: ['report', 'weekly', 'summary', 'digest', '周报', '汇报', '汇总', '总结'],
    steps: [
      {
        titleKey: 'step.weeklyReport.collect',
        service: 'github',
        action: 'pr.list',
        tool: 'github.activity.collect',
        params: { repo: REPO, window: '7d', count: 26 },
      },
      {
        titleKey: 'step.weeklyReport.summarise',
        service: 'local',
        action: 'memory.write',
        tool: 'local.summarise',
        params: { entries: 26, outline: 5 },
      },
      {
        titleKey: 'step.weeklyReport.publish',
        service: 'notion',
        action: 'notion.create',
        tool: 'notion.pages.create',
        params: { database: 'Weekly', blocks: 9, title: 'Weekly report' },
      },
    ],
  },
  {
    id: 'searchNotion',
    category: 'read',
    requires: ['notion'],
    titleKey: 'intent.searchNotion.title',
    keywords: ['搜索 notion', '搜 notion', '在 notion 里搜', 'notion 搜索', 'notion 里搜', 'notion里搜', 'notion 搜', '搜一下 notion', 'search notion', 'find in notion', 'notion search'],
    patterns: [
      /(?:搜索|搜一下|搜一搜|搜|查找|找|search|find).{0,14}notion/i,
      /notion.{0,10}(?:搜|搜索|查找|找|search)/i,
    ],
    steps: [
      {
        titleKey: 'step.searchNotion.search',
        service: 'notion',
        action: 'notion.search',
        tool: 'notion.search',
        params: { query: '' },
      },
    ],
  },
  {
    id: 'queryNotion',
    category: 'read',
    requires: ['notion'],
    titleKey: 'intent.queryNotion.title',
    keywords: ['notion 数据库', 'notion数据库', 'notion 里的记录', 'notion 数据库记录', 'notion 表', 'notion 记录', 'notion rows', 'notion database', 'query database', 'database rows'],
    patterns: [
      /(?:notion|数据库|database).{0,20}(?:数据库|database).{0,30}(?:记录|行|rows?|里|中)/i,
      /(?:看看|查看|列出|列一下|显示|读取|query|list|show).{0,24}notion.{0,24}(?:数据库|记录|database|rows?)/i,
    ],
    steps: [
      {
        titleKey: 'step.queryNotion.query',
        service: 'notion',
        action: 'notion.query',
        tool: 'notion.databases.query',
        params: { database: '', rows: 10 },
      },
    ],
  },
  {
    id: 'syncNotion',
    featured: true,
    category: 'read',
    requires: ['notion'],
    titleKey: 'intent.syncNotion.title',
    keywords: ['notion', 'doc', 'document', 'wiki', '文档', '知识库', '同步'],
    steps: [
      {
        titleKey: 'step.syncNotion.read',
        service: 'notion',
        action: 'notion.read',
        tool: 'notion.blocks.children.list',
        params: { page: 'Roadmap 2026', blocks: 42 },
      },
      {
        titleKey: 'step.syncNotion.update',
        service: 'notion',
        action: 'notion.update',
        tool: 'notion.blocks.children.append',
        params: { page: 'Roadmap 2026', blocks: 6 },
      },
    ],
  },
  {
    id: 'backupWorkspace',
    featured: true,
    category: 'system',
    requires: [],
    titleKey: 'intent.backupWorkspace.title',
    keywords: ['backup', 'back up', 'archive', 'snapshot', '备份', '归档', '快照'],
    steps: [
      {
        titleKey: 'step.backupWorkspace.collect',
        service: 'filesystem',
        action: 'file.read',
        tool: 'fs.read',
        params: { path: '~/Omni/workspace', files: 214 },
      },
      {
        titleKey: 'step.backupWorkspace.write',
        service: 'local',
        action: 'backup.create',
        tool: 'omni.backup.create',
        params: { target: '~/Omni/backups', encrypted: true, sizeMb: 42 },
      },
    ],
  },
  {
    id: 'cleanupFiles',
    featured: false,
    category: 'write',
    requires: [],
    titleKey: 'intent.cleanupFiles.title',
    keywords: ['clean up', 'cleanup', 'delete files', 'tidy', '整理文件', '清理', '删除文件'],
    steps: [
      {
        titleKey: 'step.cleanupFiles.scan',
        service: 'filesystem',
        action: 'file.read',
        tool: 'fs.scan',
        params: { path: '~/Downloads', files: 486, olderThanDays: 30 },
      },
      {
        titleKey: 'step.cleanupFiles.delete',
        service: 'filesystem',
        action: 'file.delete',
        tool: 'fs.remove',
        params: { path: '~/Downloads', count: 12, totalMb: 340 },
      },
    ],
  },
  {
    id: 'deploy',
    featured: false,
    category: 'write',
    requires: ['github'],
    titleKey: 'intent.deploy.title',
    keywords: ['deploy', 'release', 'ship', '上线', '部署', '发布'],
    steps: [
      {
        titleKey: 'step.deploy.build',
        service: 'local',
        action: 'shell.exec',
        tool: 'shell.run',
        params: { command: 'pnpm build', cwd: '~/code/omni-web' },
      },
      {
        titleKey: 'step.deploy.push',
        service: 'local',
        action: 'deploy.run',
        tool: 'deploy.push',
        params: { target: 'production', region: 'eu-west-1' },
      },
    ],
  },
  {
    id: 'scheduleMeeting',
    featured: false,
    category: 'write',
    requires: ['calendar'],
    titleKey: 'intent.scheduleMeeting.title',
    keywords: ['meeting', 'calendar', 'schedule', '会议', '日程', '安排'],
    steps: [
      {
        titleKey: 'step.scheduleMeeting.find',
        service: 'gmail',
        action: 'mail.list',
        tool: 'calendar.availability',
        params: { window: 'next-week', attendees: 4 },
      },
      {
        titleKey: 'step.scheduleMeeting.create',
        service: 'local',
        action: 'calendar.create',
        tool: 'calendar.events.insert',
        params: { attendees: 4, durationMin: 30 },
      },
    ],
  },
  {
    id: 'wechatDraft',
    category: 'write',
    requires: [],
    titleKey: 'intent.wechatDraft.title',
    keywords: ['微信消息', '微信 消息', '用微信', '通过微信', '给微信', '发微信', '微信发', '微信聊天', 'wechat'],
    steps: [
      {
        titleKey: 'step.wechatDraft.copy',
        service: 'local',
        action: 'wechat.draft',
        tool: 'local.wechat.draft',
        params: { target: '张经理', message: '今晚聚餐' },
      },
      {
        titleKey: 'step.wechatDraft.open',
        service: 'local',
        action: 'wechat.open',
        tool: 'local.wechat.open',
        params: { target: '张经理' },
      },
    ],
  },
  {
    id: 'sendQQMessage',
    category: 'write',
    requires: ['qq'],
    titleKey: 'intent.sendQQMessage.title',
    keywords: ['qq消息', 'qq 消息', '用qq', '用 qq', '通过qq', '通过 qq', 'qq聊天', 'qq好友', 'qq message', 'via qq', 'on qq', '发qq', '发 qq', 'qq群', 'qq 群', '群里', '群消息', '群聊', '群发', 'qq group'],
    steps: [
      {
        titleKey: 'step.sendQQMessage.find',
        service: 'qq',
        action: 'friend.find',
        tool: 'qq.friend.find',
        params: { target: '张三' },
      },
      {
        titleKey: 'step.sendQQMessage.send',
        service: 'qq',
        action: 'message.send',
        tool: 'qq.message.send',
        params: { target: '张三', message: '今晚加班', dryRun: true },
      },
    ],
  },
  {
    id: 'sendQQImage',
    category: 'write',
    requires: ['qq'],
    titleKey: 'intent.sendQQImage.title',
    keywords: [
      'qq图片', 'qq 图片', '发qq图片', '发 qq 图片', '发图片', '图片发给', 'qq群图片', 'qq 群图片',
      'qq 群', 'qq image', 'qq photo', 'qq picture', 'send qq image', 'send image', 'send photo',
    ],
    steps: [
      {
        titleKey: 'step.sendQQImage.find',
        service: 'qq',
        action: 'friend.find',
        tool: 'qq.friend.find',
        params: { target: '张三' },
      },
      {
        titleKey: 'step.sendQQImage.send',
        service: 'qq',
        action: 'message.send',
        tool: 'qq.message.send',
        params: { target: '张三', imageUrl: 'https://example.com/image.png', dryRun: true },
      },
    ],
  },
  {
    id: 'sendQQFile',
    category: 'write',
    requires: ['qq'],
    titleKey: 'intent.sendQQFile.title',
    patterns: [
      /(?:qq\s*文件|发(?:送|个)?\s*(?:一个)?\s*(?:qq\s*)?文件|把文件|文件发给|send\s+(?:a\s+)?(?:qq\s+)?file)/i,
    ],
    keywords: [
      'qq文件', 'qq 文件', '发qq文件', '发 qq 文件', '发文件', '发个文件', '发一个文件', '发送文件',
      '文件发给', '把文件', 'qq file', 'send qq file', 'send a file', 'send file', 'file to qq',
    ],
    steps: [
      {
        titleKey: 'step.sendQQFile.find',
        service: 'qq',
        action: 'friend.find',
        tool: 'qq.friend.find',
        params: { target: '张三' },
      },
      {
        titleKey: 'step.sendQQFile.send',
        service: 'qq',
        action: 'message.send',
        tool: 'qq.message.send',
        params: { target: '张三', dryRun: true },
      },
    ],
  },
  {
    id: 'research',
    featured: true,
    category: 'generate',
    requires: [],
    titleKey: 'intent.research.title',
    suggestionKey: 'intent.research.suggestion',
    keywords: ['research', 'compare', 'investigate', 'find out', '研究', '调研', '对比', '查一下'],
    steps: [
      {
        titleKey: 'step.research.collect',
        service: 'notion',
        action: 'notion.read',
        tool: 'notion.search',
        params: { sources: 6, pages: 18 },
      },
      {
        titleKey: 'step.research.synthesise',
        service: 'local',
        action: 'memory.write',
        tool: 'local.synthesise',
        params: { notes: 18, sections: 4 },
      },
    ],
  },
  {
    id: 'screenHelp',
    featured: false,
    category: 'read',
    requires: [],
    titleKey: 'intent.screenHelp.title',
    keywords: ['screen', 'screenshot', 'what is on', 'ocr', '屏幕', '截图', '看看这个界面'],
    steps: [
      {
        titleKey: 'step.screenHelp.capture',
        service: 'local',
        action: 'screen.capture',
        tool: 'vision.capture',
        params: { region: 'window', redact: true },
      },
      {
        titleKey: 'step.screenHelp.ocr',
        service: 'local',
        action: 'memory.write',
        tool: 'vision.ocr',
        params: { blocks: 22 },
      },
    ],
  },
  {
    id: 'generic',
    featured: false,
    category: 'generate',
    requires: [],
    titleKey: 'intent.generic.title',
    keywords: [],
    steps: [
      {
        titleKey: 'step.generic.understand',
        service: 'local',
        action: 'memory.write',
        tool: 'local.plan',
        params: { assumptions: 2 },
      },
      {
        titleKey: 'step.generic.summarise',
        service: 'local',
        action: 'memory.write',
        tool: 'local.answer',
        params: { sections: 3 },
      },
    ],
  },
];

export const INTENT_BY_ID = new Map(INTENTS.map((intent) => [intent.id, intent]));

/** Deterministic scoring; ties resolve to the earlier, more specific intent. */
/**
 * Pull the recipient and the message out of a QQ command. Supports the common
 * Chinese forms ("给张三发 QQ 消息：今晚加班", "用 QQ 给张三发消息: 今晚加班") and the
 * English "send Zhang a QQ message: ...". Anything unparsed keeps the template
 * defaults — the planner still shows those defaults in the dry run and approval.
 */
export function parseQQCommand(prompt: string): { target?: string; message?: string; group?: boolean } {
  const text = prompt.trim();
  // Group forms first: “在 QQ 群 摸鱼群 发 QQ 消息：…”, “在摸鱼群发消息：…”, “send a QQ group message …”.
  const groupPatterns: RegExp[] = [
    /(?:在|到|往|给)?\s*(?:qq\s*)?群\s*[「『"“'【\[]?([^\s」』"”'】\]，,：:]+)[」』"”'】\]]?\s*(?:里|中|内)?\s*(?:发|发送)\s*(?:一条|一个|个)?\s*(?:qq\s*)?(?:群\s*)?(?:消息|信息)?\s*[：:]\s*(.+)/i,
    /(?:在|到|往|给)\s*([^\s，,：:]+?)\s*群(?:里|中|内)?\s*(?:发|发送)\s*(?:一条|一个|个)?\s*(?:qq\s*)?(?:群\s*)?(?:消息|信息)?\s*[：:]\s*(.+)/i,
    /send\s+(?:a\s+)?(?:message\s+)?(?:to\s+)?(?:the\s+)?(?:qq\s+)?group\s+[：:]?\s*([^\s,:]+)\s*[:\-]\s*(.+)/i,
  ];
  const placeholderName = /^(?:qq|QQ|群里|群中|群内|群|里|中|内|消息|信息|聊|发|发送|群发)$/;
  for (const pattern of groupPatterns) {
    const match = pattern.exec(text);
    const target = match?.[1]?.trim();
    const message = match?.[2]?.trim();
    if (target && message && !placeholderName.test(target)) {
      return { target: target.replace(/^@/, ''), message, group: true };
    }
  }
  const groupMention =
    /(?:qq\s*群|群\s*消息|群消息|群聊|群里|群中|群发)/i.test(text) || /[^\s]群(?:里|中)?\s*发/.test(text);
  const patterns: RegExp[] = [
    /给\s*(.+?)\s*(?:发|发送|发一条|发个)\s*(?:一条|一个|个)?\s*(?:qq|QQ)?\s*(?:消息|信息)?\s*[：:]\s*(.+)/i,
    /(?:用|通过)\s*(?:qq|QQ)\s*给\s*(.+?)\s*发(?:消息|信息)?\s*[：:]\s*(.+)/i,
    /给\s*(.+?)\s*(?:发|发送)\s*(?:一条|一个|个)?\s*(?:qq|QQ)\s*(?:消息|信息)\s*[：:]\s*(.+)/i,
    /(?:send|message)\s+(.+?)\s+(?:a\s+)?(?:qq\s+)?message(?:\s+on\s+qq)?\s*[:\-]\s*(.+)/i,
    /message\s+(.+?)\s+on\s+qq\s*[:\-]\s*(.+)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const target = match?.[1]?.trim();
    const message = match?.[2]?.trim();
    if (target && message) return { target: target.replace(/^@/, ''), message };
  }
  // Partial forms: extract whatever is present so the planner can ask for the rest
  // instead of silently falling back to template defaults (which could send the wrong
  // message to the wrong person after approval).
  let target: string | undefined;
  if (groupMention) {
    // Partial group commands: “在 QQ 群 摸鱼群 发消息”, “在摸鱼群发 QQ 消息”, etc.
    for (const pattern of [
      /(?:在|到|往|给)?\s*(?:qq\s*)?群\s*[「『"“'【\[]?([^\s」』"”'】\]，,：:]+)/i,
      /(?:在|到|往|给)\s*([^\s，,：:]+?)\s*群/,
      /(?:qq\s*)?group\s+([^\s,:]+)/i,
    ]) {
      const match = pattern.exec(text);
      const value = match?.[1]?.trim();
      if (value && !/^(?:qq|QQ|群里|群中|群内|群|里|中|内|消息|信息|聊|发|发送|群发|发消息)/.test(value)) {
        target = value.replace(/^@/, '');
        break;
      }
    }
  } else {
    for (const pattern of [
      /给\s*([^\s，,：:]+)\s*(?:发|发送)/,
      /(?:用|通过)\s*(?:qq|QQ)\s*给\s*([^\s，,：:]+)/,
      /(?:send|message)\s+([^\s,:\-]+)\s+(?:a\s+)?(?:qq\s+)?message/i,
    ]) {
      const match = pattern.exec(text);
      if (match?.[1]?.trim()) {
        target = match[1].trim().replace(/^@/, '');
        break;
      }
    }
  }
  let message: string | undefined;
  const colon = /[：:]\s*(.+)$/.exec(text);
  if (colon?.[1]?.trim()) message = colon[1].trim();
  return {
    ...(target ? { target } : {}),
    ...(message ? { message } : {}),
    ...(groupMention ? { group: true } : {}),
  };
}

export function resolveStepParams(
  intentId: string,
  prompt: string,
  base: Record<string, unknown>,
  context: { localAttachment?: LocalAttachmentMeta } = {},
): Record<string, unknown> {
  if (intentId === 'wechatDraft') {
    const parsed = parseWechatCommand(prompt);
    return {
      ...base,
      ...(parsed.target ? { target: parsed.target } : {}),
      ...(parsed.message ? { message: parsed.message } : {}),
    };
  }
  if (intentId === 'giteaCloseIssue') {
    const parsed = parseIssueThreadCommand(prompt);
    const next: Record<string, unknown> = { ...base };
    if (parsed.repo && 'repo' in base) next.repo = parsed.repo;
    if (parsed.number !== undefined && 'number' in base) next.number = parsed.number;
    return next;
  }
  if (intentId === 'giteaIssues') {
    const parsed = parseIssueThreadCommand(prompt);
    const next: Record<string, unknown> = { ...base };
    if (parsed.repo && 'repo' in base) next.repo = parsed.repo;
    return next;
  }
  if (intentId === 'mergePr') {
    const parsed = parsePrCommand(prompt);
    const next: Record<string, unknown> = { ...base };
    if (parsed.repo && 'repo' in base) next.repo = parsed.repo;
    if (parsed.number !== undefined && 'number' in base) next.number = parsed.number;
    if ('merge_method' in base) {
      next.merge_method = /(?:squash|压缩)/i.test(prompt) ? 'squash' : /(?:rebase|变基)/i.test(prompt) ? 'rebase' : 'merge';
    }
    return next;
  }
  if (intentId === 'searchNotion') {
    const parsed = parseNotionQuery(prompt);
    const next: Record<string, unknown> = { ...base };
    if (parsed.query && 'query' in base) next.query = parsed.query;
    return next;
  }
  if (intentId === 'queryNotion') {
    const parsed = parseNotionDatabase(prompt);
    const next: Record<string, unknown> = { ...base };
    if (parsed.database && 'database' in base) next.database = parsed.database;
    return next;
  }
  if (intentId === 'createIssue' || intentId === 'listIssues') {
    const parsed = parseIssueCommand(prompt);
    const next: Record<string, unknown> = { ...base };
    if (parsed.repo && 'repo' in base) next.repo = parsed.repo;
    if (parsed.title && 'title' in base) next.title = parsed.title;
    if (parsed.body && 'body' in base) next.body = parsed.body;
    return next;
  }
  if (intentId === 'labelIssue') {
    const parsed = parseIssueThreadCommand(prompt);
    const labels = parseIssueLabels(prompt);
    const next: Record<string, unknown> = { ...base };
    if (parsed.repo && 'repo' in base) next.repo = parsed.repo;
    if (parsed.number !== undefined && 'number' in base) next.number = parsed.number;
    if (labels.length > 0 && 'labels' in base) next.labels = labels.join(',');
    return next;
  }
  if (intentId === 'commentIssue' || intentId === 'closeIssue') {
    const parsed = parseIssueThreadCommand(prompt);
    const next: Record<string, unknown> = { ...base };
    if (parsed.repo && 'repo' in base) next.repo = parsed.repo;
    if (parsed.number !== undefined && 'number' in base) next.number = parsed.number;
    if (parsed.body && 'body' in base) next.body = parsed.body;
    if (parsed.stateReason && 'state_reason' in base) next.state_reason = parsed.stateReason;
    return next;
  }
  if (intentId === 'sendQQImage') {
    const parsed = parseQQImageCommand(prompt);
    // Only the send step carries media metadata; the recipient lookup step must not, or
    // it would consume the one-shot attachment before the send runs.
    const isSendStep = 'imageUrl' in base || 'dryRun' in base;
    const localImage = isSendStep && !parsed.imageUrl && context.localAttachment?.kind === 'image' ? context.localAttachment : undefined;
    // The template's example URL must never leak into a plan: drop it and only add the
    // user's URL or the attached local image metadata.
    const { imageUrl: _defaultImageUrl, ...rest } = base;
    return {
      ...rest,
      ...(parsed.target ? { target: parsed.target } : {}),
      ...(parsed.imageUrl ? { imageUrl: parsed.imageUrl } : {}),
      ...(localImage ? { localAttachment: localImage } : {}),
      ...(parsed.message ? { message: parsed.message } : {}),
      ...(parsed.group ? { group: true } : {}),
    };
  }
  if (intentId === 'sendQQFile') {
    const parsed = parseQQFileCommand(prompt);
    const isSendStep = 'dryRun' in base || 'fileBase64' in base;
    const localFile = isSendStep && context.localAttachment?.kind === 'file' ? context.localAttachment : undefined;
    return {
      ...base,
      ...(parsed.target ? { target: parsed.target } : {}),
      ...(localFile ? { localAttachment: localFile } : {}),
      ...(parsed.message ? { message: parsed.message } : {}),
      ...(parsed.group ? { group: true } : {}),
    };
  }
  if (intentId !== 'sendQQMessage') return base;
  const parsed = parseQQCommand(prompt);
  return {
    ...base,
    ...(parsed.target ? { target: parsed.target } : {}),
    ...(parsed.message ? { message: parsed.message } : {}),
    ...(parsed.group ? { group: true } : {}),
  };
}


/**
 * Pull the recipient and the draft text out of a WeChat command. Omni cannot send
 * through WeChat automatically (no open desktop API), so this only prepares a draft:
 * the text goes to the clipboard and WeChat is opened — the user picks the contact and
 * presses send. Missing pieces are asked via ClarifyCard, never defaulted.
 */
export function parseWechatCommand(prompt: string): { target?: string; message?: string } {
  const text = prompt.trim();
  const patterns: RegExp[] = [
    /给\s*(.+?)\s*(?:发|发送|发一条|发个)\s*(?:一条|一个|个)?\s*(?:微信)?\s*(?:消息|信息)?\s*[：:]\s*(.+)/i,
    /(?:用|通过)\s*(?:微信|wechat)\s*给\s*(.+?)\s*发(?:消息|信息)?\s*[：:]\s*(.+)/i,
    /(?:发|发送)\s*(?:微信|wechat)\s*消息\s*给\s*(.+?)\s*[：:]\s*(.+)/i,
    /(?:send|message)\s+(.+?)\s+(?:a\s+)?(?:wechat\s+)?message(?:\s+on\s+wechat)?\s*[:\-]\s*(.+)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const target = match?.[1]?.trim();
    const message = match?.[2]?.trim();
    if (target && message) return { target: target.replace(/^@/, ''), message };
  }
  let target: string | undefined;
  for (const pattern of [
    /给\s*([^\s，,：:]+)\s*(?:发|发送)/,
    /(?:用|通过)\s*(?:微信|wechat)\s*给\s*([^\s，,：:]+)/,
    /消息\s*给\s*([^\s，,：:]+)/i,
  ]) {
    const match = pattern.exec(text);
    if (match?.[1]?.trim() && !/^(?:微信|wechat)$/i.test(match[1].trim())) {
      target = match[1].trim().replace(/^@/, '');
      break;
    }
  }
  let message: string | undefined;
  const colon = /[：:]\s*(.+)$/.exec(text);
  if (colon?.[1]?.trim()) message = colon[1].trim();
  return { ...(target ? { target } : {}), ...(message ? { message } : {}) };
}


/**
 * Pull recipient/group, image URL and an optional caption out of a QQ image command.
 * Group forms: “在 QQ 群 摸鱼群 发图片：https://…”, “在摸鱼群发 QQ 图片：https://…”.
 * Private forms: “给张三发 QQ 图片：https://…”, “send Alice a QQ image: https://…”.
 * The caption is only taken when explicitly written as “并说：…” / “caption: …”.
 */
export function parseQQImageCommand(prompt: string): { target?: string; group?: boolean; imageUrl?: string; message?: string } {
  const text = prompt.trim();
  const urlMatch = /(https?:\/\/[^\s，,）)\]}」』"']+)/i.exec(text);
  const imageUrl = urlMatch?.[1]?.replace(/[。.，,;；!！?？]+$/, '');
  const captionMatch = /(?:并说|并附言|配文|文字|caption)\s*[：:]\s*(.+)$/i.exec(text);
  const message = captionMatch?.[1]?.trim();
  const placeholderName = /^(?:qq|QQ|群里|群中|群内|群|里|中|内|图片|图|照片|发|发送|发图片|发图|群发|消息|信息)$/;
  const groupPatterns: RegExp[] = [
    /(?:在|到|往)?\s*(?:qq\s*)?群\s*[「『"“'【\[]?([^\s」』"”'】\]，,：:]+)[」』"”'】\]]?\s*(?:里|中|内)?\s*(?:发|发送)\s*(?:一张|一张图片|图片|照片|图)?/i,
    /(?:在|到|往|给)\s*([^\s，,：:]+?)\s*群(?:里|中|内)?\s*(?:发|发送)\s*(?:一张|一张图片|图片|照片|图)?/i,
    /send\s+(?:a\s+)?(?:qq\s+)?(?:image|photo|picture)\s+(?:to\s+)?(?:the\s+)?(?:qq\s+)?group\s+([^\s,:]+)/i,
  ];
  if (/(?:qq\s*群|群\s*图片|群图片|群里|群中|群内)/i.test(text) || /[^\s]群(?:里|中)?\s*发/.test(text)) {
    for (const pattern of groupPatterns) {
      const match = pattern.exec(text);
      const target = match?.[1]?.trim();
      if (target && !placeholderName.test(target)) {
        return {
          target: target.replace(/^@/, ''),
          group: true,
          ...(imageUrl ? { imageUrl } : {}),
          ...(message ? { message } : {}),
        };
      }
    }
  }
  const privatePatterns: RegExp[] = [
    /给\s*(.+?)\s*(?:发|发送|发一张|发张|发个)\s*(?:一张|一张张|张|个)?\s*(?:qq|QQ)?\s*(?:图片|照片|图)/i,
    /(?:用|通过)\s*(?:qq|QQ)\s*给\s*(.+?)\s*发\s*(?:一张|张)?\s*(?:qq|QQ)?\s*(?:图片|照片|图)/i,
    /(?:send|message)\s+(.+?)\s+(?:a\s+)?(?:qq\s+)?(?:image|photo|picture)/i,
  ];
  for (const pattern of privatePatterns) {
    const match = pattern.exec(text);
    const target = match?.[1]?.trim();
    if (target && !placeholderName.test(target)) {
      return {
        target: target.replace(/^@/, ''),
        ...(imageUrl ? { imageUrl } : {}),
        ...(message ? { message } : {}),
      };
    }
  }
  // Partial: only a URL or only a recipient (group mention already handled above).
  let target: string | undefined;
  for (const pattern of [/给\s*([^\s，,：:]+)\s*(?:发|发送)/, /(?:send|message)\s+([^\s,:\-]+)\s+(?:a\s+)?(?:qq\s+)?(?:image|photo|picture)/i]) {
    const match = pattern.exec(text);
    const value = match?.[1]?.trim();
    if (value && !placeholderName.test(value)) {
      target = value.replace(/^@/, '');
      break;
    }
  }
  return {
    ...(target ? { target } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(message ? { message } : {}),
  };
}


/**
 * Pull recipient (friend or group) and an optional caption out of a QQ file command.
 * The file bytes are never part of the prompt — they come from the composer attachment
 * registry; a missing attachment is asked for via ClarifyCard.
 */
export function parseQQFileCommand(prompt: string): { target?: string; group?: boolean; message?: string } {
  const text = prompt.trim();
  const captionMatch = /(?:并说|并附言|配文|文字|caption)\s*[：:]\s*(.+)$/i.exec(text);
  const message = captionMatch?.[1]?.trim();
  const placeholderName = /^(?:qq|QQ|群里|群中|群内|群|里|中|内|文件|发|发送|发文件|发送文件|消息|信息)$/;
  const withoutCaption = message ? text.slice(0, captionMatch!.index).trim() : text;
  const groupPatterns: RegExp[] = [
    /(?:在|到|往)?\s*(?:qq\s*)?群\s*[「『"“'【\[]?([^\s」』"”'】\]，,：:]+)[」』"”'】\]]?\s*(?:里|中|内)?\s*(?:发|发送)\s*(?:一个|个)?\s*(?:qq\s*)?文件/i,
    /(?:在|到|往|给)\s*([^\s，,：:]+?)\s*群(?:里|中|内)?\s*(?:发|发送)\s*(?:一个|个)?\s*(?:qq\s*)?文件/i,
    /send\s+(?:a\s+)?(?:qq\s+)?file\s+(?:to\s+)?(?:the\s+)?(?:qq\s+)?group\s+([^\s,:]+)/i,
  ];
  if (/(?:qq\s*群|群里|群中|群内|群文件)/i.test(text) || /[^\s]群(?:里|中)?\s*发/.test(text)) {
    for (const pattern of groupPatterns) {
      const match = pattern.exec(withoutCaption);
      const target = match?.[1]?.trim();
      if (target && !placeholderName.test(target)) {
        return { target: target.replace(/^@/, ''), group: true, ...(message ? { message } : {}) };
      }
    }
  }
  const privatePatterns: RegExp[] = [
    /给\s*(.+?)\s*(?:发|发送|发个|发一个)\s*(?:一个|个)?\s*(?:qq|QQ)?\s*文件/i,
    /(?:用|通过)\s*(?:qq|QQ)\s*给\s*(.+?)\s*发\s*(?:一个|个)?\s*(?:qq|QQ)?\s*文件/i,
    /(?:send|message)\s+(.+?)\s+(?:a\s+)?(?:qq\s+)?file\b/i,
    /(?:把|将)?\s*文件\s*(?:发给|发送给)\s*([^\s，,：:]+)/i,
  ];
  for (const pattern of privatePatterns) {
    const match = pattern.exec(withoutCaption);
    const target = match?.[1]?.trim();
    if (target && !placeholderName.test(target)) {
      return { target: target.replace(/^@/, ''), ...(message ? { message } : {}) };
    }
  }
  // Partial: only the recipient was named.
  for (const pattern of [/给\s*([^\s，,：:]+)\s*(?:发|发送)/, /(?:send|message)\s+([^\s,:\-]+)\s+(?:a\s+)?(?:qq\s+)?file\b/i]) {
    const match = pattern.exec(withoutCaption);
    const value = match?.[1]?.trim();
    if (value && !placeholderName.test(value)) {
      return { target: value.replace(/^@/, ''), ...(message ? { message } : {}) };
    }
  }
  return { ...(message ? { message } : {}) };
}

/**
 * Pull `owner/repo`, a title and an optional body out of an issue command.
 *   “给 acme/omni-web 提个 issue：登录页在 Safari 下白屏”
 *   “给 acme/omni-web 提个 issue：标题：… 正文：…”
 *   “create an issue on acme/omni-web: Login page is blank\\nDetails: …”
 * Missing repo/title is asked via ClarifyCard, never defaulted.
 */
export function parseIssueCommand(prompt: string): { repo?: string; title?: string; body?: string } {
  const text = prompt.trim();
  const repoMatch = /(?<![A-Za-z0-9_./-])([A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99})(?![A-Za-z0-9_./-])/.exec(text);
  let repo = repoMatch?.[1]?.replace(/[.,;:]+$/, '');
  if (repo && (repo.includes('..') || /^[./]/.test(repo))) repo = undefined;

  let content = '';
  const colon = text.search(/[：:]/);
  if (colon >= 0) {
    content = text.slice(colon + 1).trim();
  } else {
    const afterIssue = /(?:提(?:一?个?)?\s*issue|issue|bug|工单)\s*(.+)$/i.exec(text);
    content = afterIssue?.[1]?.trim() ?? '';
  }

  let title = '';
  let body: string | undefined;
  const explicitTitle = /(?:标题|title)\s*[：:]\s*([^\n]+)/i.exec(content);
  const explicitBody = /(?:正文|内容|详情|body|details)\s*[：:]\s*([\s\S]+)$/i.exec(content);
  if (explicitTitle) {
    title = explicitTitle[1]!.replace(/\s*(?:正文|内容|详情|body|details)\s*[：:][\s\S]*$/i, '').trim();
    if (explicitBody) body = explicitBody[1]!.trim();
  } else if (content) {
    const inlineSplit = /^(.*?)\s*(?:正文|内容|详情|body|details)\s*[：:]\s*([\s\S]+)$/i.exec(content);
    if (inlineSplit) {
      title = inlineSplit[1]!.trim();
      body = inlineSplit[2]!.trim();
    } else {
      const lines = content.split(/\r?\n/);
      title = (lines[0] ?? '').trim();
      const rest = lines.slice(1).join('\n').trim();
      if (rest) body = rest;
    }
  }
  title = title.replace(/^[：:，,\s]+/, '').trim();
  if (title.length > 200) title = title.slice(0, 200);
  if (body && body.length > 4000) body = body.slice(0, 4000);
  return { ...(repo ? { repo } : {}), ...(title ? { title } : {}), ...(body ? { body } : {}) };
}


/**
 * Parse an issue thread command (comment / close):
 *   “给 acme/omni-web 的 issue 71 评论：已确认，正在修复”
 *   “关闭 acme/omni-web 的 issue #71”
 *   “comment on acme/omni-web#71: looks good” / “close issue 71 in acme/omni-web”
 * Missing repo/number/body is asked via ClarifyCard, never defaulted.
 */
export function parseIssueThreadCommand(prompt: string): { repo?: string; number?: number; body?: string; stateReason?: 'completed' | 'not_planned' } {
  const text = prompt.trim();
  const repoMatch = /(?<![A-Za-z0-9_./-])([A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99})(?![A-Za-z0-9_./-])/.exec(text);
  let repo = repoMatch?.[1]?.replace(/[.,;:]+$/, '');
  if (repo && (repo.includes('..') || /^[./]/.test(repo))) repo = undefined;

  const colon = text.search(/[：:]/);
  const head = colon >= 0 ? text.slice(0, colon) : text;
  let number: number | undefined;
  for (const pattern of [
    /#\s*(\d{1,6})\b/,
    /(?:issue|工单|问题)\s*#?\s*(\d{1,6})\b/i,
    /(?:第\s*)?(\d{1,6})\s*号/,
    /(?<![\w/.-])(\d{1,6})(?![\w/.-])/,
  ]) {
    const match = pattern.exec(head);
    if (match?.[1]) {
      const value = Number(match[1]);
      if (Number.isInteger(value) && value > 0) {
        number = value;
        break;
      }
    }
  }

  let body: string | undefined;
  // Only a comment carries text; a close command must not treat “原因：completed” as a body.
  const wantsBody = /(?:评论|留言|回复|comment|reply)/i.test(text);
  if (wantsBody) {
    if (colon >= 0) {
      const content = text.slice(colon + 1).trim();
      if (content) body = content.slice(0, 4000);
    } else {
      const explicit = /(?:评论|留言|回复|comment|reply)\s*(?:内容|body)?\s*[：:]\s*([\s\S]+)$/i.exec(text);
      if (explicit?.[1]?.trim()) body = explicit[1].trim().slice(0, 4000);
    }
  }
  let stateReason: 'completed' | 'not_planned' | undefined;
  const reason = /(?:原因|reason)\s*[：:]\s*(completed|not_planned|已完成|不计划)/i.exec(text);
  if (reason?.[1]) stateReason = /not_planned|不计划/i.test(reason[1]) ? 'not_planned' : 'completed';
  return { ...(repo ? { repo } : {}), ...(number ? { number } : {}), ...(body ? { body } : {}), ...(stateReason ? { stateReason } : {}) };
}


/** Parse comma/、-separated label names after 标签/labels/tags. Maximum five, deduped. */
export function parseIssueLabels(prompt: string): string[] {
  const text = prompt.trim();
  const marker = /(?:标签|labels?|tags?)\s*[：:]?\s*([^\n]+)$/i.exec(text);
  let raw = marker?.[1]?.trim() ?? '';
  if (!raw) return [];
  // “label issue 71” / “tags #71” refer to the issue, not to labels.
  if (/^(?:issue\b|#\s*\d+)/i.test(raw)) return [];
  raw = raw.replace(/[?？。.!！]+$/g, '').trim();
  const labels: string[] = [];
  for (const token of raw.split(/[,，、;；]+/)) {
    const cleaned = token.trim().replace(/^["'“”]+|["'“”]+$/g, '').slice(0, 50);
    if (!cleaned || labels.includes(cleaned)) continue;
    labels.push(cleaned);
    if (labels.length >= 5) break;
  }
  return labels;
}



/** Pull the search text from “搜索 Notion：发布计划” / “在 Notion 里搜一下 发布计划” / “search notion for roadmap”. */
export function parseNotionQuery(prompt: string): { query?: string } {
  const text = prompt.trim();
  const patterns = [
    /(?:搜索|搜一下|搜一搜|搜|查找|找|search|find)\s*(?:一下)?\s*(?:在\s*)?notion\s*(?:里|中|for|about)?\s*[：:]?\s*(.+)$/i,
    /notion\s*(?:里|中)?\s*(?:搜索|搜一下|搜一搜|搜|查找|找)\s*(?:一下)?\s*[：:]?\s*(.+)$/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const raw = (match[1] ?? '').trim().replace(/^[：:""''“”]+|[。.!！]+$/g, '').trim();
    if (raw) return { query: raw.slice(0, 120) };
  }
  return {};
}

/** Pull the database name from “看看 Notion 数据库 Weekly 里的记录” / “query notion database Weekly rows”. */
export function parseNotionDatabase(prompt: string): { database?: string } {
  const text = prompt.trim();
  const patterns = [
    /数据库\s*[「『""“”']?([^「」『』""“”'，,。；;\n]{1,60}?)[」』""“”']?\s*(?:里|中|的|下|所有|记录|rows?|records?|entries)/i,
    /(?:database|db)\s*[「『""“”']?([^「」『』""“”'，,。；;\n]{1,60}?)[」』""“”']?\s*(?:rows?|records?|entries|items|里|中|的)/i,
  ];
  const connectors = /^[里的中\s]*(?:记录|列表|rows?|records?|entries|items)?$/i;
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const raw = (match[1] ?? '').trim();
    if (!raw || connectors.test(raw)) continue;
    return { database: raw.slice(0, 60) };
  }
  return {};
}


/** Pull repo + PR number (“合并 acme/omni-web 的 PR 73” / “merge pull request 75 in acme/omni-web”). */
export function parsePrCommand(prompt: string): { repo?: string; number?: number } {
  const parsed = parseIssueThreadCommand(prompt);
  const text = prompt.trim();
  let number = parsed.number;
  for (const pattern of [
    /(?:pr|pull request|pull-request|合并请求|拉取请求)\s*#?\s*(\d{1,6})\b/i,
    /#\s*(\d{1,6})\b/,
  ]) {
    const match = pattern.exec(text);
    if (match?.[1]) {
      number = Number(match[1]);
      break;
    }
  }
  return { ...(parsed.repo ? { repo: parsed.repo } : {}), ...(number !== undefined ? { number } : {}) };
}

/* ------------------------------------------------------ compound commands */

const COMPOUND_SPLIT =
  /\s*(?:，\s*然后|,\s*然后|然后|，\s*接着|,\s*接着|接着|，\s*并且|,\s*并且|并且|，\s*同时|,\s*同时|同时|；|;|\n+|，\s*再|,\s*再|\s+and\s+then\s+|\s+then\s+)\s*/i;

/** An intent whose prompt-dependent fields are complete (so a compound plan needs no ClarifyCard). */
function segmentComplete(intentId: string, text: string): boolean {
  switch (intentId) {
    case 'sendQQMessage': {
      const parsed = parseQQCommand(text);
      return Boolean(parsed.target && parsed.message);
    }
    case 'sendQQImage': {
      const parsed = parseQQImageCommand(text);
      return Boolean(parsed.target && parsed.imageUrl);
    }
    case 'sendQQFile':
      // A local file can never be supplied inside one compound sentence.
      return false;
    case 'wechatDraft': {
      const parsed = parseWechatCommand(text);
      return Boolean(parsed.target && parsed.message);
    }
    case 'createIssue': {
      const parsed = parseIssueCommand(text);
      return Boolean(parsed.repo && parsed.title);
    }
    case 'listIssues':
      return Boolean(parseIssueCommand(text).repo);
    case 'commentIssue': {
      const parsed = parseIssueThreadCommand(text);
      return Boolean(parsed.repo && parsed.number !== undefined && parsed.body);
    }
    case 'closeIssue': {
      const parsed = parseIssueThreadCommand(text);
      return Boolean(parsed.repo && parsed.number !== undefined);
    }
    case 'labelIssue': {
      const parsed = parseIssueThreadCommand(text);
      return Boolean(parsed.repo && parsed.number !== undefined && parseIssueLabels(text).length > 0);
    }
    case 'mergePr': {
      const parsed = parsePrCommand(text);
      return Boolean(parsed.repo && parsed.number !== undefined);
    }
    case 'giteaIssues':
      return Boolean(parseIssueThreadCommand(text).repo);
    case 'giteaCloseIssue': {
      const parsed = parseIssueThreadCommand(text);
      return Boolean(parsed.repo && parsed.number !== undefined);
    }
    case 'searchNotion':
      return Boolean(parseNotionQuery(text).query);
    case 'queryNotion':
      return Boolean(parseNotionDatabase(text).database);
    default:
      return true;
  }
}

/**
 * Split a compound request (“先 A，然后 B”) into 2–3 complete single-intent segments.
 *
 * Conservative by design: every segment must resolve to a specific intent AND have no
 * missing prompt-dependent fields (no ClarifyCard can be answered for a half-plan), and
 * a message body containing a connector word (“今晚先吃饭然后看电影”) fails the second
 * segment's intent check, so it stays one normal intent. Anything else returns null and
 * the caller plans it as a single intent exactly as before.
 */
export function splitCompoundPrompt(prompt: string): { intentId: string; text: string }[] | null {
  const text = prompt.trim();
  if (!text) return null;
  if (!/(然后|接着|并且|同时|；|;|\n|，\s*再|,\s*再|and\s+then|\bthen\b)/i.test(text)) return null;
  const parts = text
    .split(COMPOUND_SPLIT)
    .map((part) => part.trim().replace(/[，,;；。.!！]+$/g, '').trim())
    .filter((part) => part.length > 0);
  if (parts.length < 2 || parts.length > 3) return null;
  const segments: { intentId: string; text: string }[] = [];
  for (const part of parts) {
    if (part.length < 2) return null;
    const detected = detectIntent(part);
    if (!detected.intent || detected.intent.id === 'generic' || detected.score <= 0) return null;
    if (!segmentComplete(detected.intent.id, part)) return null;
    segments.push({ intentId: detected.intent.id, text: part });
  }
  return segments.length >= 2 ? segments : null;
}

export function detectIntent(prompt: string): { intent: IntentDef; score: number } {
  const text = prompt.toLowerCase();
  let best = { intent: INTENT_BY_ID.get('generic') as IntentDef, score: 0 };
  for (const intent of INTENTS) {
    if (intent.id === 'generic') continue;
    let score = 0;
    for (const keyword of intent.keywords) {
      const needle = keyword.toLowerCase();
      if (!needle) continue;
      if (text.includes(needle)) score += needle.length >= 4 ? 3 : 2;
    }
    if (intent.patterns?.some((pattern) => pattern.test(prompt))) score += 6;
    if (score > best.score) best = { intent, score };
  }
  return best;
}

export interface ModelProvider {
  id: string;
  label: string;
  /** True when inference stays on the device (the default, and the promise). */
  local: boolean;
  plan(prompt: string, ctx: { repo: string; locale: string }): { intentId: string; rationale: string };
}

/**
 * Ships in the box. Deliberately *not* an LLM: it is honest about being a
 * deterministic planner and it cannot hallucinate an action that is not in the
 * catalogue — which is also the safest possible thing to demo the trust model on.
 */
export const deterministicProvider: ModelProvider = {
  id: 'omni-planner-v1',
  label: 'Omni Planner (deterministic, on-device)',
  local: true,
  plan(prompt) {
    const { intent, score } = detectIntent(prompt);
    return { intentId: intent.id, rationale: score > 0 ? `keyword-score:${score}` : 'fallback:generic' };
  },
};

export const TINY_MODEL_NOTICE = {
  id: 'omni-tiny-0.5b',
  label: 'Omni Tiny 0.5B (Q4)',
  sizeMb: 300,
  tier: 'tiny' as const,
  capabilityKey: 'model.tinyCapability',
};
