/**
 * Approvals centre — feature-scoped string table (§9.4).
 *
 * Registered next to the component that uses it, exactly as
 * docs/CONTRACTS.md §3 requires. The `en` and `zh` objects must keep an
 * identical key set: the i18n parity check fails the build otherwise.
 *
 * Keys already shipped in `src/core/i18n/base.ts` are reused rather than
 * duplicated: `common.*`, `approvalStatus.*`, `risk.*`, `reversibility.*`,
 * `dryrun.*`, `error.*`, `estop.*`, `nav.*`.
 *
 * The `rule.*` keys are the contract with `core/policy/kernel.ts`: that module
 * returns translation keys (`rule.forbiddenHighRisk`, `rule.badParamKey:<key>`,
 * …) and this table is the only place they become human sentences. The
 * `action.*` keys are the `labelKey`s declared in `core/policy/risk.ts`, which
 * no other table registers.
 */
import { registerMessages } from '../../core/i18n';

const en: Record<string, string> = {
  /* ---------------------------------------------------------------- page */
  'appr.title': 'Approvals',
  'appr.desc':
    'Every action that needs your word before it happens lands here. Nothing runs until you decide.',
  'appr.tab.inbox': 'Inbox',
  'appr.tab.rules': 'Auto-approval rules',
  'appr.pendingCount': '{n} waiting for your decision',
  'appr.filterLabel': 'Filter by risk',
  'appr.loading': 'Loading approvals',

  /* --------------------------------------------------------------- e-stop */
  'appr.estop.title': 'Emergency stop is engaged',
  'appr.estop.body':
    'Approvals are frozen while the emergency stop is engaged. Nothing can be approved or rejected until it is released; frozen items remember where they came from.',
  'appr.estop.approveDisabled': 'Approvals are frozen during an emergency stop',

  /* ----------------------------------------------------------------- rows */
  'appr.pinned': 'Pinned',
  'appr.frozen.from': 'Frozen while {state}',
  'appr.redline.note':
    'A red line blocked this step. It cannot be approved from here — the task was stopped.',
  'appr.row.checkbox': 'Select the approval for {step}',
  'appr.row.open': 'Open the approval for {step}',
  'appr.countdown.days': '{d}d {h}h left',
  'appr.countdown.hours': '{h}h {m}m left',
  'appr.countdown.minutes': '{m}m {s}s left',
  'appr.countdown.overdue': 'Past the deadline',

  /* ---------------------------------------------------------------- empty */
  'appr.empty.title': 'All clear',
  'appr.empty.body':
    'Nothing is waiting for your word. Low-risk actions that match an auto-approval rule run on their own; everything else asks you first.',
  'appr.empty.action': 'Go to Tasks',
  'appr.emptyFiltered.title': 'Nothing matches this filter',
  'appr.emptyFiltered.body': 'Clear the risk filter to see everything that is waiting for a decision.',
  'appr.emptyFiltered.action': 'Clear the filter',
  'appr.select.none.title': 'Select an approval',
  'appr.select.none.body': 'Pick an item on the left to see its dry run, fingerprint and deadline.',

  /* ---------------------------------------------------------------- error */
  'appr.error.title': 'The approval list could not be built',
  'appr.error.body':
    'The stored workspace does not match the approval model, so list rows cannot be rendered safely. Retrying rebuilds the projection from the store.',
  'appr.error.missingRef.title': 'This approval points at nothing',
  'appr.error.missingRef.body':
    'Its task or step is no longer in the workspace, so the dry run cannot be shown and approving would be guesswork.',
  'appr.error.missingSnapshot.title': 'The dry run snapshot is missing',
  'appr.error.missingSnapshot.body':
    'Without the snapshot there is nothing to fingerprint the current parameters against, so approving would be unsafe.',
  'appr.error.recovery': 'Reject it with a reason, or open the task to re-run the dry run.',
  'appr.error.terminal': 'This approval is no longer waiting for a decision.',
  'appr.error.missing': 'This approval is no longer in the workspace.',
  'appr.error.generic': 'The action failed ({code}).',

  /* --------------------------------------------------------------- detail */
  'appr.detail.employee': 'Employee',
  'appr.detail.step': 'Step',
  'appr.detail.service': 'Service',
  'appr.detail.task': 'Task',
  'appr.detail.created': 'Raised',
  'appr.detail.deadline': 'Deadline',
  'appr.detail.timeLeft': 'Time left',
  'appr.detail.deadlinePolicy': 'Timeout policy',
  'appr.detail.deadlinePolicyValue': '{h} h window (configurable 1 h – 7 d)',
  'appr.detail.reminderAt': 'Reminder at {time}',
  'appr.detail.reminderPolicy':
    'The reminder fires at min(2 h, 20% of the window), never sooner than 10 minutes in.',
  'appr.detail.reminderSent': 'Reminder already sent at {time}',
  'appr.detail.noParams': 'This snapshot carries no parameters.',
  'appr.detail.actions': 'Decision',
  'appr.detail.frozenTitle': 'Frozen during the emergency stop',

  /* -------------------------------------------------------------- actions */
  'appr.action.approve': 'Approve',
  'appr.action.reject': 'Reject',
  'appr.action.openTask': 'Open the task',
  'appr.action.more': 'Approval actions',
  'appr.action.simulate': 'Simulate deadline (demo)',
  'appr.action.simulateHint': 'Demo',
  'appr.snapshot.body':
    'The parameters changed after this dry run was recorded, so the fingerprint no longer matches. A new dry run has to run before this can be approved — the request will come back with a fresh snapshot.',

  /* -------------------------------------------------------------- decided */
  'appr.decided.title': 'Decision recorded',
  'appr.decided.approved': 'You approved this at {time}.',
  'appr.decided.rejected': 'You rejected this at {time}.',
  'appr.decided.timedOut': 'The deadline passed at {time}, so it was rejected automatically.',
  'appr.decided.redline': 'A red line stopped this step at {time}.',
  'appr.decided.reason': 'Reason',
  'appr.decided.back': 'Back to the inbox',

  /* ---------------------------------------------------------------- batch */
  'appr.batch.selected': '{n} selected',
  'appr.batch.clear': 'Clear selection',
  'appr.batch.selectAll': 'Select every visible item',
  'appr.batch.approve': 'Approve selected',
  'appr.batch.reject': 'Reject selected',
  'appr.batch.highRiskBlocked':
    'High-risk and irreversible items must be approved one by one — a batch can never cover them (§6.4). Deselect them to batch-approve the rest.',
  'appr.batch.frozenBlocked': 'Approvals are frozen during an emergency stop.',
  'appr.toast.approved': 'Approved',
  'appr.toast.rejected': 'Rejected',
  'appr.toast.batchApprove': '{ok} approved, {blocked} blocked',
  'appr.toast.batchReject': '{ok} rejected, {blocked} blocked',
  'appr.toast.simulated': 'Deadline simulated — the approval was recorded as timed out',

  /* --------------------------------------------------------------- reject */
  'appr.reject.title': 'Reject this approval',
  'appr.reject.desc':
    'The employee stops the task and your reason is written to the audit log. The reason is mandatory.',
  'appr.reject.batchTitle': 'Reject {n} approvals',
  'appr.reject.batchDesc':
    'Every selected approval is rejected with the same reason. The reason is mandatory and goes into the audit log.',
  'appr.reject.reasonLabel': 'Why are you rejecting?',
  'appr.reject.reasonPlaceholder': 'For example: the archive set is too large for this mailbox.',
  'appr.reject.reasonRequired': 'A reason is required — the employee and the audit log both need it.',
  'appr.reject.confirm': 'Reject',

  /* ---------------------------------------------------------------- rules */
  'rule.title': 'Auto-approval rules',
  'rule.desc':
    'A rule lets one employee skip the queue for one narrow low-risk action. Rules are re-checked on every action and expire on their own.',
  'rule.count': '{n} rules',
  'rule.col.employee': 'Employee',
  'rule.col.service': 'Service',
  'rule.col.action': 'Action',
  'rule.col.params': 'Parameter allowlist',
  'rule.col.expiry': 'Expires',
  'rule.col.enabled': 'Enabled',
  'rule.col.actions': 'Actions',
  'rule.paramAny': 'any value',
  'rule.paramEmpty': 'No parameters — the rule matches whatever the arguments are',
  'rule.expiry.inDays': 'in {n} d',
  'rule.expiry.expired': 'Expired',
  'rule.new': 'New rule',
  'rule.loading': 'Loading rules',
  'rule.empty.title': 'No auto-approval rules',
  'rule.empty.body':
    'Every approval keeps coming to you until you add a rule. A rule is deliberately narrow: one employee, one service, one action, exact parameter values.',
  'rule.empty.action': 'Create the first rule',
  'rule.toggle': 'Auto-approve {action} for {employee}',
  'rule.delete.label': 'Delete the rule for {action}',
  'rule.delete.title': 'Delete this rule?',
  'rule.delete.body':
    'The employee will need your approval again for this action. Past auto-approvals are not undone and stay in the audit log.',
  'rule.delete.confirm': 'Delete rule',
  'rule.blocked.title': 'This rule cannot auto-approve',
  'rule.legacyNote': 'The policy kernel now refuses this class of action, so the employee always asks.',
  'rule.hint': 'Rules are re-checked on every single action, not once at creation time.',
  'rule.toast.created': 'Rule created',
  'rule.toast.deleted': 'Rule deleted',
  'rule.toast.enabled': 'Rule enabled',
  'rule.toast.disabled': 'Rule paused',

  /* -------------------------------- kernel contract (core/policy/kernel.ts) */
  'rule.forbiddenHighRisk': 'Rules can never cover a high-risk action.',
  'rule.forbiddenIrreversible': 'Rules can never cover an irreversible action.',
  'rule.forbiddenEgress': 'Rules can never cover an action that sends data off this machine.',
  'rule.forbiddenRedline': 'Rules can never cover a red-line action.',
  'rule.expiryInPast': 'The expiry has to be in the future.',
  'rule.expiryTooLong': 'A rule may last at most 30 days.',
  'rule.serviceMismatch': 'That action belongs to a different service.',
  'rule.badParamKey': '"{key}" is not a usable parameter name.',
  'rule.emptyAllowlist': 'Every parameter needs at least one allowed value.',
  'rule.regexLikeValue': 'Values are matched exactly — pattern characters are not allowed.',
  'rule.constraint.title': 'What a rule can never approve',
  'rule.constraint.body':
    'High-risk actions, irreversible actions, anything that sends data off this machine and every red-line action always need a human. A rule only skips the queue for one narrow low-risk action with exact parameter values — never a pattern, never a wildcard across actions.',

  /* -------------------------------------------------------------- wizard */
  'rule.wizard.title': 'New auto-approval rule',
  'rule.wizard.counter': 'Step {n} of {total}',
  'rule.wizard.step1.title': 'Who may skip the queue?',
  'rule.wizard.step1.desc': 'A rule belongs to exactly one employee. It is never shared.',
  'rule.wizard.step2.title': 'Which action?',
  'rule.wizard.step2.desc':
    'One service and one action per rule. Only actions the policy kernel allows a rule to cover are listed.',
  'rule.wizard.step3.title': 'Which parameter values are allowed?',
  'rule.wizard.step3.desc':
    'Values are exact-match strings, never regular expressions. The rule only fires when every listed value matches.',
  'rule.wizard.step4.title': 'How long should it last?',
  'rule.wizard.step4.desc':
    'Rules expire on their own. Seven days is the safe default; thirty days is the maximum.',
  'rule.wizard.employeeLabel': 'Employee',
  'rule.wizard.serviceLabel': 'Service',
  'rule.wizard.actionLabel': 'Action',
  'rule.wizard.expiryLabel': 'Lifetime',
  'rule.wizard.choose': 'Choose…',
  'rule.wizard.days7': '7 days',
  'rule.wizard.days30': '30 days',
  'rule.wizard.addParam': 'Add a parameter',
  'rule.wizard.paramKey': 'Parameter name',
  'rule.wizard.paramValues': 'Allowed values',
  'rule.wizard.keyPlaceholder': 'e.g. repo',
  'rule.wizard.valuePlaceholder': 'exact value',
  'rule.wizard.addValue': 'Add value',
  'rule.wizard.removeValue': 'Remove {value}',
  'rule.wizard.removeParam': 'Remove the {key} parameter',
  'rule.wizard.noParamsNote':
    'No parameters: the rule matches this action whatever the arguments are. Adding parameters narrows it.',
  'rule.wizard.needEmployee': 'Choose an employee to continue.',
  'rule.wizard.needAction': 'Choose a service and an action to continue.',
  'rule.wizard.blockedTitle': 'This action cannot be covered by a rule',
  'rule.wizard.validationTitle': 'This rule cannot be saved yet',
  'rule.wizard.create': 'Create rule',
  'rule.wizard.review': 'Review',
  'rule.wizard.summary': '{employee} · {service} · {action}',
  'rule.wizard.summaryParams': 'Parameters: {params}',
  'rule.wizard.summaryNone': 'No parameters',
  'rule.wizard.summaryExpiry': 'Expires in {n} days',

  /* ------------------------------------------------------------- services */
  'svc.github': 'GitHub',
  'svc.gitea': 'Gitea',
  'svc.gmail': 'Gmail',
  'svc.qq': 'QQ',
  'svc.notion': 'Notion',
  'svc.filesystem': 'Filesystem',
  'svc.local': 'This machine',

  /* ------------------------- action labels (labelKey in core/policy/risk) */
  'action.repoRead': 'Read a repository',
  'action.prList': 'List pull requests',
  'action.prDiff': 'Read pull-request diffs',
  'action.prReview': 'Post a review',
  'action.prComment': 'Comment on a pull request',
  'action.prMerge': 'Merge a pull request',
  'action.issueList': 'List issues',
  'action.issueComment': 'Comment on an issue',
  'action.issueCreate': 'Create a GitHub issue',
  'action.issueClose': 'Close an issue',
  'action.issueLabel': 'Label an issue',
  'action.mailList': 'Read mail',
  'action.mailDraft': 'Draft a reply',
  'action.mailArchive': 'Archive threads',
  'action.mailLabel': 'Label mail',
  'action.qqMessageSend': 'Send a QQ message',
  'action.qqFriendFind': 'Look up a QQ friend',
  'action.wechatDraft': 'Prepare a WeChat draft (copy text)',
  'action.wechatOpen': 'Open WeChat',
  'action.mailSend': 'Send mail',
  'action.notionRead': 'Read a Notion page',
  'action.notionSearch': 'Search Notion',
  'action.notionQuery': 'Read Notion database rows',
  'action.notionCreate': 'Create a Notion page',
  'action.notionUpdate': 'Update a Notion page',
  'action.fileRead': 'Read a file',
  'action.fileWrite': 'Write a file',
  'action.fileDelete': 'Delete files',
  'action.calendarCreate': 'Create a calendar event',
  'action.memoryWrite': 'Write to memory',
  'action.backupCreate': 'Create a backup',
  'action.screenCapture': 'Capture the screen',
  'action.shellExec': 'Run a shell command',
  'action.deployRun': 'Deploy',
  'action.unknown': 'Unknown action',
};

const zh: Record<string, string> = {
  /* ---------------------------------------------------------------- page */
  'appr.title': '审批',
  'appr.desc': '需要你点头才会执行的动作都会出现在这里。在你做出决定之前，什么都不会运行。',
  'appr.tab.inbox': '待批',
  'appr.tab.rules': '自动批准规则',
  'appr.pendingCount': '{n} 项等待你决定',
  'appr.filterLabel': '按风险筛选',
  'appr.loading': '正在加载审批',

  /* --------------------------------------------------------------- e-stop */
  'appr.estop.title': '急停已启用',
  'appr.estop.body':
    '急停期间审批全部冻结，在解除之前既不能批准也不能拒绝；被冻结的条目会记住冻结前所处的状态。',
  'appr.estop.approveDisabled': '急停期间审批已冻结',

  /* ----------------------------------------------------------------- rows */
  'appr.pinned': '已置顶',
  'appr.frozen.from': '冻结前处于{state}',
  'appr.redline.note': '红线拦截了这一步，无法在这里批准——任务已被终止。',
  'appr.row.checkbox': '选择「{step}」的审批',
  'appr.row.open': '打开「{step}」的审批',
  'appr.countdown.days': '剩 {d} 天 {h} 小时',
  'appr.countdown.hours': '剩 {h} 小时 {m} 分',
  'appr.countdown.minutes': '剩 {m} 分 {s} 秒',
  'appr.countdown.overdue': '已过截止时间',

  /* ---------------------------------------------------------------- empty */
  'appr.empty.title': '一切正常',
  'appr.empty.body':
    '没有待你决定的事项。命中自动批准规则的低风险动作会自行执行，其余动作一定先来问你。',
  'appr.empty.action': '前往任务',
  'appr.emptyFiltered.title': '当前筛选下没有条目',
  'appr.emptyFiltered.body': '清除风险筛选即可看到全部待批事项。',
  'appr.emptyFiltered.action': '清除筛选',
  'appr.select.none.title': '选择一条审批',
  'appr.select.none.body': '在左侧选中一项，即可查看它的预演、指纹与截止时间。',

  /* ---------------------------------------------------------------- error */
  'appr.error.title': '无法构建审批列表',
  'appr.error.body':
    '已保存的工作区数据与审批模型不一致，无法安全渲染列表行。重试会从存储中重新构建视图。',
  'appr.error.missingRef.title': '这条审批没有对应的对象',
  'appr.error.missingRef.body': '它所属的任务或步骤已不在工作区中，无法显示预演，批准等于盲猜。',
  'appr.error.missingSnapshot.title': '缺少预演快照',
  'appr.error.missingSnapshot.body':
    '没有快照就没有可比对当前参数的指纹，此时批准不安全。',
  'appr.error.recovery': '填写理由拒绝它，或打开任务重新执行预演。',
  'appr.error.terminal': '这条审批已不再等待决定。',
  'appr.error.missing': '这条审批已不在工作区中。',
  'appr.error.generic': '操作失败（{code}）。',

  /* --------------------------------------------------------------- detail */
  'appr.detail.employee': '数字员工',
  'appr.detail.step': '步骤',
  'appr.detail.service': '服务',
  'appr.detail.task': '任务',
  'appr.detail.created': '发起时间',
  'appr.detail.deadline': '截止时间',
  'appr.detail.timeLeft': '剩余时间',
  'appr.detail.deadlinePolicy': '超时策略',
  'appr.detail.deadlinePolicyValue': '{h} 小时窗口（可在 1 小时 – 7 天之间配置）',
  'appr.detail.reminderAt': '提醒时间 {time}',
  'appr.detail.reminderPolicy':
    '提醒在「2 小时」与「窗口时长的 20%」中较小者触发，最早不早于第 10 分钟。',
  'appr.detail.reminderSent': '已于 {time} 发出提醒',
  'appr.detail.noParams': '该快照没有携带任何参数。',
  'appr.detail.actions': '决定',
  'appr.detail.frozenTitle': '急停期间被冻结',

  /* -------------------------------------------------------------- actions */
  'appr.action.approve': '批准',
  'appr.action.reject': '拒绝',
  'appr.action.openTask': '打开任务',
  'appr.action.more': '审批操作',
  'appr.action.simulate': '模拟到期（演示）',
  'appr.action.simulateHint': '演示',
  'appr.snapshot.body':
    '这条预演记录之后参数发生了变化，指纹已不再匹配。必须重新执行一次预演才能批准——该请求会带着新的快照重新回来。',

  /* -------------------------------------------------------------- decided */
  'appr.decided.title': '决定已记录',
  'appr.decided.approved': '你在 {time} 批准了它。',
  'appr.decided.rejected': '你在 {time} 拒绝了它。',
  'appr.decided.timedOut': '截止时间在 {time} 已过，因此被自动按拒绝处理。',
  'appr.decided.redline': '红线在 {time} 终止了这一步。',
  'appr.decided.reason': '理由',
  'appr.decided.back': '返回待批列表',

  /* ---------------------------------------------------------------- batch */
  'appr.batch.selected': '已选择 {n} 项',
  'appr.batch.clear': '清除选择',
  'appr.batch.selectAll': '选中所有可见项',
  'appr.batch.approve': '批量批准',
  'appr.batch.reject': '批量拒绝',
  'appr.batch.highRiskBlocked':
    '高风险与不可逆条目必须逐条批准，批量操作永远不能覆盖它们（§6.4）。取消勾选后其余条目仍可批量批准。',
  'appr.batch.frozenBlocked': '急停期间审批已冻结。',
  'appr.toast.approved': '已批准',
  'appr.toast.rejected': '已拒绝',
  'appr.toast.batchApprove': '已批准 {ok} 项，被拦截 {blocked} 项',
  'appr.toast.batchReject': '已拒绝 {ok} 项，被拦截 {blocked} 项',
  'appr.toast.simulated': '已模拟到期——该审批被记录为超时拒绝',

  /* --------------------------------------------------------------- reject */
  'appr.reject.title': '拒绝这条审批',
  'appr.reject.desc': '数字员工会停止该任务，你的理由会写入审计日志。理由是必填的。',
  'appr.reject.batchTitle': '拒绝 {n} 条审批',
  'appr.reject.batchDesc': '所有选中项都用同一条理由拒绝。理由是必填的，并会写入审计日志。',
  'appr.reject.reasonLabel': '你为什么要拒绝？',
  'appr.reject.reasonPlaceholder': '例如：需要归档的邮件对这个邮箱来说太多了。',
  'appr.reject.reasonRequired': '必须填写理由——数字员工与审计日志都需要它。',
  'appr.reject.confirm': '拒绝',

  /* ---------------------------------------------------------------- rules */
  'rule.title': '自动批准规则',
  'rule.desc':
    '规则只允许某一位员工对某一个窄范围的低风险动作跳过队列。每一次动作都会重新校验，规则也会自动过期。',
  'rule.count': '共 {n} 条规则',
  'rule.col.employee': '数字员工',
  'rule.col.service': '服务',
  'rule.col.action': '动作',
  'rule.col.params': '参数白名单',
  'rule.col.expiry': '到期',
  'rule.col.enabled': '启用',
  'rule.col.actions': '操作',
  'rule.paramAny': '任意值',
  'rule.paramEmpty': '无参数——只要动作一致，无论参数如何都会命中',
  'rule.expiry.inDays': '{n} 天后',
  'rule.expiry.expired': '已过期',
  'rule.new': '新建规则',
  'rule.loading': '正在加载规则',
  'rule.empty.title': '还没有自动批准规则',
  'rule.empty.body':
    '在你添加规则之前，所有审批都会到你这里。规则刻意做得很窄：一位员工、一个服务、一个动作、精确的参数值。',
  'rule.empty.action': '创建第一条规则',
  'rule.toggle': '为{employee}自动批准{action}',
  'rule.delete.label': '删除{action}的规则',
  'rule.delete.title': '删除这条规则？',
  'rule.delete.body': '该员工对这个动作会重新需要你的批准。过去的自动批准不会被撤销，会留在审计日志里。',
  'rule.delete.confirm': '删除规则',
  'rule.blocked.title': '这条规则已无法自动批准',
  'rule.legacyNote': '策略内核已拒绝这一类动作，因此该员工现在总会来问你。',
  'rule.hint': '规则在每一次动作上都会重新校验，而不是创建时校验一次。',
  'rule.toast.created': '规则已创建',
  'rule.toast.deleted': '规则已删除',
  'rule.toast.enabled': '规则已启用',
  'rule.toast.disabled': '规则已暂停',

  /* -------------------------------- kernel contract (core/policy/kernel.ts) */
  'rule.forbiddenHighRisk': '规则永远不能覆盖高风险动作。',
  'rule.forbiddenIrreversible': '规则永远不能覆盖不可逆动作。',
  'rule.forbiddenEgress': '规则永远不能覆盖会把数据发送到本机之外的动作。',
  'rule.forbiddenRedline': '规则永远不能覆盖命中红线的动作。',
  'rule.expiryInPast': '到期时间必须在未来。',
  'rule.expiryTooLong': '规则最长只能持续 30 天。',
  'rule.serviceMismatch': '该动作属于另一个服务。',
  'rule.badParamKey': '「{key}」不是可用的参数名。',
  'rule.emptyAllowlist': '每个参数至少需要一个允许值。',
  'rule.regexLikeValue': '取值按精确匹配——不允许出现模式字符。',
  'rule.constraint.title': '规则永远不能批准的事项',
  'rule.constraint.body':
    '高风险动作、不可逆动作、任何会把数据发送到本机之外的动作，以及所有命中红线的动作，永远需要人来决定。规则只能让一个窄范围的低风险动作跳过队列，参数按精确值匹配——既不能用模式，也不能跨动作通配。',

  /* -------------------------------------------------------------- wizard */
  'rule.wizard.title': '新建自动批准规则',
  'rule.wizard.counter': '第 {n} 步，共 {total} 步',
  'rule.wizard.step1.title': '谁可以跳过队列？',
  'rule.wizard.step1.desc': '一条规则只属于一位员工，绝不共享。',
  'rule.wizard.step2.title': '哪个动作？',
  'rule.wizard.step2.desc': '一条规则对应一个服务与一个动作。列表只显示策略内核允许被规则覆盖的动作。',
  'rule.wizard.step3.title': '允许哪些参数值？',
  'rule.wizard.step3.desc': '取值是精确匹配的字符串，绝不是正则表达式。每个列出的值都匹配时规则才会生效。',
  'rule.wizard.step4.title': '有效期多长？',
  'rule.wizard.step4.desc': '规则会自动过期。7 天是安全的默认值，30 天是上限。',
  'rule.wizard.employeeLabel': '数字员工',
  'rule.wizard.serviceLabel': '服务',
  'rule.wizard.actionLabel': '动作',
  'rule.wizard.expiryLabel': '有效期',
  'rule.wizard.choose': '请选择…',
  'rule.wizard.days7': '7 天',
  'rule.wizard.days30': '30 天',
  'rule.wizard.addParam': '添加参数',
  'rule.wizard.paramKey': '参数名',
  'rule.wizard.paramValues': '允许值',
  'rule.wizard.keyPlaceholder': '例如 repo',
  'rule.wizard.valuePlaceholder': '精确值',
  'rule.wizard.addValue': '添加取值',
  'rule.wizard.removeValue': '移除「{value}」',
  'rule.wizard.removeParam': '移除「{key}」参数',
  'rule.wizard.noParamsNote': '未设置参数：只要动作一致，无论参数如何都会命中。添加参数可以收窄范围。',
  'rule.wizard.needEmployee': '请先选择一位数字员工。',
  'rule.wizard.needAction': '请先选择服务与动作。',
  'rule.wizard.blockedTitle': '该动作不能被规则覆盖',
  'rule.wizard.validationTitle': '这条规则暂时还不能保存',
  'rule.wizard.create': '创建规则',
  'rule.wizard.review': '确认',
  'rule.wizard.summary': '{employee} · {service} · {action}',
  'rule.wizard.summaryParams': '参数：{params}',
  'rule.wizard.summaryNone': '无参数',
  'rule.wizard.summaryExpiry': '有效期 {n} 天',

  /* ------------------------------------------------------------- services */
  'svc.github': 'GitHub',
  'svc.gitea': 'Gitea',
  'svc.qq': 'QQ',
  'svc.gmail': 'Gmail',
  'svc.notion': 'Notion',
  'svc.filesystem': '文件系统',
  'svc.local': '本机',

  /* ------------------------- action labels (labelKey in core/policy/risk) */
  'action.repoRead': '读取仓库',
  'action.prList': '列出拉取请求',
  'action.prDiff': '读取拉取请求差异',
  'action.prReview': '提交评审意见',
  'action.prComment': '评论拉取请求',
  'action.prMerge': '合并拉取请求',
  'action.issueList': '列出议题',
  'action.issueComment': '评论议题',
  'action.issueCreate': '创建 GitHub issue',
  'action.issueClose': '关闭议题',
  'action.issueLabel': '给议题打标签',
  'action.mailList': '读取邮件',
  'action.mailDraft': '起草回复',
  'action.mailArchive': '归档会话',
  'action.mailLabel': '给邮件打标签',
  'action.qqMessageSend': '发送 QQ 消息',
  'action.qqFriendFind': '查找 QQ 好友',
  'action.wechatDraft': '准备微信草稿（复制文本）',
  'action.wechatOpen': '打开微信',
  'action.mailSend': '发送邮件',
  'action.notionRead': '读取 Notion 页面',
  'action.notionSearch': '搜索 Notion',
  'action.notionQuery': '读取 Notion 数据库记录',
  'action.notionCreate': '创建 Notion 页面',
  'action.notionUpdate': '更新 Notion 页面',
  'action.fileRead': '读取文件',
  'action.fileWrite': '写入文件',
  'action.fileDelete': '删除文件',
  'action.calendarCreate': '创建日程',
  'action.memoryWrite': '写入记忆',
  'action.backupCreate': '创建备份',
  'action.screenCapture': '截取屏幕',
  'action.shellExec': '执行 shell 命令',
  'action.deployRun': '部署',
  'action.unknown': '未知动作',
};

registerMessages({ en, zh });
