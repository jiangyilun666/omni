/**
 * Shortcut placeholders: a saved command may contain `{编号}` / `{repo}` style fields
 * that are filled when the shortcut runs. Nothing here executes anything — these are
 * pure string helpers shared by the store (substitution) and the UI (prompt dialog).
 */
const PLACEHOLDER_GLOBAL = /\{([^{}\n]{1,30})\}/g;
const PLACEHOLDER_TEST = /\{[^{}\n]{1,30}\}/;

export const SHORTCUT_VALUE_LIMIT = 200;

export function extractPlaceholders(prompt: string): string[] {
  const names: string[] = [];
  for (const match of prompt.matchAll(PLACEHOLDER_GLOBAL)) {
    const name = (match[1] ?? '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function hasUnfilledPlaceholders(prompt: string): boolean {
  return PLACEHOLDER_TEST.test(prompt);
}

export function fillShortcutPrompt(prompt: string, values: Record<string, string>): string {
  return prompt.replace(PLACEHOLDER_GLOBAL, (match, rawName: string) => {
    const name = rawName.trim();
    const value = typeof values[name] === 'string' ? values[name]!.trim().slice(0, SHORTCUT_VALUE_LIMIT) : '';
    return value ? value : match;
  });
}

/** A sensible default shortcut name taken from a message (user can edit before saving). */
export function suggestShortcutName(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim().replace(/[。.!！?？]+$/g, '');
  const head = cleaned.split(/[，,；;\n]|然后|接着|并且|同时/)[0]?.trim() || cleaned;
  return head.slice(0, 40);
}
