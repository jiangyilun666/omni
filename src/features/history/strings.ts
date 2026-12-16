/**
 * History-page strings: cross-message search results, selection toolbar and batch export.
 *
 * Existing `history.*` keys (title, search placeholder, empty state, rename/delete) live
 * in `src/app/shell-strings.ts` and are reused; only the keys added by the search and
 * batch-export features are declared here.
 */
import { registerMessages } from '../../core/i18n';

registerMessages({
  en: {
    'history.select': 'Select {title}',
    'history.selectAll': 'Select all',
    'history.clearSelection': 'Clear',
    'history.selectedCount': '{n} selected',
    'history.exportSelected': 'Export selected',
    'history.exportFormat': 'Export format',
    'history.exportMarkdown': 'Markdown',
    'history.exportJson': 'JSON',
    'history.messageMatches': '{count, plural, one {# message matches} other {# messages match}}',
    'history.matchSnippet': 'Match: {snippet}',
    'history.noMessageMatch': 'No conversations match “{query}”',
    'history.noMessageMatchDesc': 'Search looks through conversation titles, message text and attachment names.',
    'history.clearSearch': 'Clear search',
    'history.exportSaved': 'Saved to {path}',
    'history.exportDone': 'Exported: {file}',
    'history.exportCanceled': 'Export canceled',
    'history.exportFailed': 'Export failed',
    'history.export.docHeading': '# Omni sessions export',
    'history.export.docMeta': 'Exported {time} · {sessions} sessions · {messages} messages',
  },
  zh: {
    'history.select': '选择 {title}',
    'history.selectAll': '全选',
    'history.clearSelection': '清除',
    'history.selectedCount': '已选 {n} 项',
    'history.exportSelected': '导出所选',
    'history.exportFormat': '导出格式',
    'history.exportMarkdown': 'Markdown 文档',
    'history.exportJson': 'JSON 数据',
    'history.messageMatches': '{count} 条消息匹配',
    'history.matchSnippet': '匹配片段：{snippet}',
    'history.noMessageMatch': '没有与“{query}”匹配的会话',
    'history.noMessageMatchDesc': '搜索会匹配会话标题、消息内容和附件名称。',
    'history.clearSearch': '清除搜索',
    'history.exportSaved': '已保存到 {path}',
    'history.exportDone': '已导出：{file}',
    'history.exportCanceled': '已取消导出',
    'history.exportFailed': '导出失败',
    'history.export.docHeading': '# Omni 会话导出',
    'history.export.docMeta': '导出时间 {time} · {sessions} 个会话 · {messages} 条消息',
  },
});
