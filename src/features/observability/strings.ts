/**
 * Observability surface strings (§6.7).
 *
 * The ledger deliberately has three separately labelled figures, so every one
 * of them carries its own label, unit and basis sentence — never a shared total.
 */
import { registerMessages } from '../../core/i18n';

const en = {
  'obs.title': 'Observability',
  'obs.desc': 'Replay what happened, inspect every step, and see what the work actually cost.',
  'obs.export': 'Export audit',

  /* --------------------------------------------------------------- filters */
  'obs.filter.range': 'Time range',
  'obs.range.1h': 'Last hour',
  'obs.range.24h': 'Last 24 hours',
  'obs.range.7d': 'Last 7 days',
  'obs.range.30d': 'Last 30 days',
  'obs.range.all': 'All time',
  'obs.filter.employee': 'Employee',
  'obs.filter.allEmployees': 'All employees',
  'obs.filter.result': 'Result',
  'obs.filter.allResults': 'All results',

  /* ------------------------------------------------------------- left list */
  'obs.list.title': 'Audit events',
  'obs.list.count': '{count, plural, one {# event} other {# events}}',
  'obs.list.empty.title': 'No events in this range',
  'obs.list.empty.desc': 'Widen the time range, or clear the employee and result filters.',
  'obs.list.empty.action': 'Show all time',
  'obs.list.select': 'Select event {seq}',
  'obs.list.duration': 'Duration',
  'obs.list.hint': 'Select an event to inspect the task behind it.',

  /* ------------------------------------------------------------ right pane */
  'obs.right.empty.title': 'Select an event',
  'obs.right.empty.desc': 'Pick an audit event on the left to open its task trace, replay and cost.',
  'obs.tab.trace': 'Trace',
  'obs.tab.replay': 'Replay',
  'obs.tab.ledger': 'Ledger',

  /* ----------------------------------------------------------------- trace */
  'obs.trace.title': 'Task trace',
  'obs.trace.desc': 'Every step of “{task}”, with its parameters, result and error code.',
  'obs.trace.steps': '{count, plural, one {# step} other {# steps}}',
  'obs.trace.openTask': 'Open task detail',

  /* ---------------------------------------------------------------- replay */
  'obs.replay.title': 'Replay',
  'obs.replay.desc': 'Step through the task exactly as the event log recorded it.',
  'obs.replay.note': 'Event log only; screenshots are off by default.',
  'obs.replay.captureOff': 'Screen recording is off.',
  'obs.replay.captureOn': 'Screen recording is on in settings — this build still replays the event log only.',
  'obs.replay.play': 'Play',
  'obs.replay.pause': 'Pause',
  'obs.replay.prev': 'Previous event',
  'obs.replay.next': 'Next event',
  'obs.replay.position': 'Event {n} of {total}',
  'obs.replay.end': 'End of the event log.',
  'obs.replay.current': 'Current event',
  'obs.replay.params': 'Parameters (masked)',
  'obs.replay.empty.title': 'No events to replay',
  'obs.replay.empty.desc': 'This task has no audit events, so there is nothing to step through.',
  'obs.replay.scrub': 'Event position',

  /* ---------------------------------------------------------------- ledger */
  'obs.ledger.title': 'Cost ledger',
  'obs.ledger.desc': 'Three figures with three different bases. They are never added up into one number.',
  'obs.ledger.estimated': 'Estimated',
  'obs.ledger.measured': 'Measured',
  'obs.ledger.local.title': 'Local compute',
  'obs.ledger.local.formula': 'tokens ÷ {tps} tok/s ÷ 3600 × {watts} W ÷ 1000 × {price}/kWh',
  'obs.ledger.local.basis': '{tokens} tokens over {steps} steps, priced with the bundled device power model.',
  'obs.ledger.cloud.title': 'Cloud spend',
  'obs.ledger.cloud.formula': 'measured requests × provider price',
  'obs.ledger.cloud.basisOff': 'No request left the machine: cloud fallback is off.',
  'obs.ledger.cloud.basisOn': 'Cloud fallback is enabled, but no request was made in this range.',
  'obs.ledger.hours.title': 'Saved hours',
  'obs.ledger.hours.value': '{n} h',
  'obs.ledger.hours.formula': '{count, plural, one {# successful task} other {# successful tasks}} × {minutes} min baseline',
  'obs.ledger.hours.basis': 'Estimated from the task baseline below. This is not a time clock.',
  'obs.ledger.baseline': 'Baseline per successful task (minutes)',
  'obs.ledger.baselineHint': 'Change the baseline to see how sensitive the estimate is.',
  'obs.ledger.none': 'No successful tasks in this range, so there is nothing to price.',
  'obs.ledger.notSummed': 'These three figures are deliberately not summed.',

  /* ------------------------------------------------------------- integrity */
  'obs.integrity.title': 'Audit integrity',
  'obs.integrity.desc': 'A hash chain over every recorded action. One edited record breaks every link after it.',
  'obs.integrity.ok': 'Chain verified',
  'obs.integrity.broken': 'Chain broken',
  'obs.integrity.records': 'Records',
  'obs.integrity.anchor': 'Anchor root hash',
  'obs.integrity.anchorNote': 'Local only — not anchored to any external service in V1.',
  'obs.integrity.verify': 'Verify now',
  'obs.integrity.checkedCount': 'Verified {n} records',
  'obs.integrity.brokenAt': 'The chain fails at sequence {seq} ({reason}).',
  'obs.integrity.reason.hash-mismatch': 'hash mismatch',
  'obs.integrity.reason.prev-mismatch': 'previous-hash mismatch',
  'obs.integrity.reason.sequence-gap': 'sequence gap',
  'obs.integrity.errorTitle': 'Audit chain failed verification',
  'obs.integrity.errorDesc': 'Every figure on this page is unverified until the chain verifies again. Export the log and inspect sequence {seq}.',
  'obs.integrity.reverified': 'Audit chain checked',
  'obs.integrity.unknownError': 'verification error',

  /* ---------------------------------------------------------------- export */
  'obs.export.title': 'Export audit log',
  'obs.export.desc': 'The export contains the {count} records behind the current filter, with parameters already masked.',
  'obs.export.maskedNote': 'Secret-looking fields were replaced before they were written, so the export cannot contain them.',
  'obs.export.confirmLabel': 'I understand the export is masked and may still reveal operational detail.',
  'obs.export.confirm': 'Download JSON',
  'obs.export.done': 'Audit export downloaded',
  'obs.export.scope': 'Filter: {range} · {employee} · {result}',
  'obs.export.empty': 'Nothing matches this filter, so there is nothing to export.',
};

type Key = keyof typeof en;

const zh = {
  'obs.title': '可观测',
  'obs.desc': '回放发生过的事、查看每一步，并看清这些工作真实的成本。',
  'obs.export': '导出审计',

  'obs.filter.range': '时间范围',
  'obs.range.1h': '最近 1 小时',
  'obs.range.24h': '最近 24 小时',
  'obs.range.7d': '最近 7 天',
  'obs.range.30d': '最近 30 天',
  'obs.range.all': '全部时间',
  'obs.filter.employee': '员工',
  'obs.filter.allEmployees': '全部员工',
  'obs.filter.result': '结果',
  'obs.filter.allResults': '全部结果',

  'obs.list.title': '审计事件',
  'obs.list.count': '{count} 条事件',
  'obs.list.empty.title': '该范围内没有事件',
  'obs.list.empty.desc': '放宽时间范围，或清除员工与结果筛选。',
  'obs.list.empty.action': '查看全部时间',
  'obs.list.select': '选择第 {seq} 条事件',
  'obs.list.duration': '耗时',
  'obs.list.hint': '选择一条事件，查看它背后的任务。',

  'obs.right.empty.title': '请选择一条事件',
  'obs.right.empty.desc': '在左侧选择一条审计事件，查看它的任务链路、回放与成本。',
  'obs.tab.trace': '链路',
  'obs.tab.replay': '回放',
  'obs.tab.ledger': '账本',

  'obs.trace.title': '任务链路',
  'obs.trace.desc': '“{task}”的每一步，含参数、结果与错误码。',
  'obs.trace.steps': '{count} 个步骤',
  'obs.trace.openTask': '打开任务详情',

  'obs.replay.title': '回放',
  'obs.replay.desc': '按事件日志记录的顺序逐步回放该任务。',
  'obs.replay.note': '仅事件日志；截屏记录默认关闭。',
  'obs.replay.captureOff': '屏幕记录处于关闭状态。',
  'obs.replay.captureOn': '设置中的屏幕记录已开启——本版本仍然只回放事件日志。',
  'obs.replay.play': '播放',
  'obs.replay.pause': '暂停',
  'obs.replay.prev': '上一条事件',
  'obs.replay.next': '下一条事件',
  'obs.replay.position': '第 {n} 条 / 共 {total} 条事件',
  'obs.replay.end': '事件日志已到末尾。',
  'obs.replay.current': '当前事件',
  'obs.replay.params': '参数（已脱敏）',
  'obs.replay.empty.title': '没有可回放的事件',
  'obs.replay.empty.desc': '该任务没有审计事件，因此没有可逐步回放的内容。',
  'obs.replay.scrub': '事件位置',

  'obs.ledger.title': '成本账本',
  'obs.ledger.desc': '三个口径不同的数字，绝不加总成一个数。',
  'obs.ledger.estimated': '估算',
  'obs.ledger.measured': '实测',
  'obs.ledger.local.title': '本机算力',
  'obs.ledger.local.formula': '令牌数 ÷ {tps} tok/s ÷ 3600 × {watts} W ÷ 1000 × {price}/kWh',
  'obs.ledger.local.basis': '共 {tokens} 个令牌、{steps} 个步骤，按内置的设备功耗模型计价。',
  'obs.ledger.cloud.title': '云端支出',
  'obs.ledger.cloud.formula': '实测请求数 × 供应商单价',
  'obs.ledger.cloud.basisOff': '没有任何请求离开本机：云端回退已关闭。',
  'obs.ledger.cloud.basisOn': '云端回退已开启，但该范围内没有发起请求。',
  'obs.ledger.hours.title': '节省工时',
  'obs.ledger.hours.value': '{n} 小时',
  'obs.ledger.hours.formula': '{count} 个成功任务 × {minutes} 分钟基线',
  'obs.ledger.hours.basis': '按下面的任务基线估算，不是实际计时。',
  'obs.ledger.baseline': '每个成功任务的基线（分钟）',
  'obs.ledger.baselineHint': '调整基线，看看估算有多敏感。',
  'obs.ledger.none': '该范围内没有成功任务，暂无可计价内容。',
  'obs.ledger.notSummed': '这三个数字刻意不做加总。',

  'obs.integrity.title': '审计完整性',
  'obs.integrity.desc': '对每条记录做哈希链；任何一条被改动，之后的链接全部失效。',
  'obs.integrity.ok': '链路校验通过',
  'obs.integrity.broken': '链路已断裂',
  'obs.integrity.records': '记录数',
  'obs.integrity.anchor': '锚点根哈希',
  'obs.integrity.anchorNote': '仅本地——V1 未锚定到任何外部服务。',
  'obs.integrity.verify': '立即校验',
  'obs.integrity.checkedCount': '已校验 {n} 条记录',
  'obs.integrity.brokenAt': '链路在第 {seq} 条（{reason}）处校验失败。',
  'obs.integrity.reason.hash-mismatch': '哈希不一致',
  'obs.integrity.reason.prev-mismatch': '前序哈希不一致',
  'obs.integrity.reason.sequence-gap': '序号缺口',
  'obs.integrity.errorTitle': '审计链校验未通过',
  'obs.integrity.errorDesc': '在链路重新校验通过之前，本页所有数字都不可信。请导出日志并检查第 {seq} 条。',
  'obs.integrity.reverified': '审计链已校验',
  'obs.integrity.unknownError': '校验异常',

  'obs.export.title': '导出审计日志',
  'obs.export.desc': '导出内容为当前筛选下的 {count} 条记录，参数已脱敏。',
  'obs.export.maskedNote': '疑似密钥字段在写入前就已被替换，因此导出内容不可能包含它们。',
  'obs.export.confirmLabel': '我明白导出内容已脱敏，但仍可能暴露业务细节。',
  'obs.export.confirm': '下载 JSON',
  'obs.export.done': '审计日志已导出',
  'obs.export.scope': '筛选：{range} · {employee} · {result}',
  'obs.export.empty': '当前筛选下没有记录，因此没有可导出的内容。',
};

const parity: Record<Key, string> = zh;
void parity;

registerMessages({ en, zh });

export { en as obsMessagesEn, zh as obsMessagesZh };
