/**
 * Every literal translation key used in the source must exist in both locales.
 *
 * The dictionary tests prove en/zh tables have identical key sets, but they cannot see a
 * key that the UI asks for and nobody registered (that renders the raw key on screen —
 * which is how the language-step title shipped as "locale.chooseEnglish").
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dictionaryFor } from '../src/core/i18n';
import '../src/core/i18n/base';
import '../src/app/shell-strings';

const tables = import.meta.glob('../src/{app,features}/**/{strings,messages}.ts', { eager: true });
void tables;
// Models.tsx registers the model-section strings at module scope (it predates the
// strings.ts convention); import it too so its keys count as registered.
import '../src/features/settings/sections/Models';

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry) && !/\.d\.ts$/.test(entry)) out.push(full);
  }
  return out;
}

describe('translation keys used by the source are registered', () => {
  it('every literal t()/xxKey key exists in English and Chinese', () => {
    const root = join(process.cwd(), 'src');
    const en = dictionaryFor('en');
    const zh = dictionaryFor('zh');
    const missing = new Set<string>();
    const callPattern = /\bt\(\s*'([a-zA-Z][\w.]*)'/g;
    const keyPropPattern = /(?:Key|key)\s*[:=]\s*'([a-z][\w]*\.[\w.]+)'/g;
    for (const file of walk(root)) {
      const text = readFileSync(file, 'utf8');
      for (const pattern of [callPattern, keyPropPattern]) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(text))) {
          const key = match[1] as string;
          if (!key.includes('.')) continue;
          // Skip values that are clearly not i18n keys (URLs, file names, css classes).
          if (/^[\w-]+\.(ts|tsx|ts|js|css|json|md|html|png|svg|com|org|io)$/.test(key)) continue;
          if (!(key in en) || !(key in zh)) missing.add(`${relative(root, file)}: ${key}`);
        }
      }
    }
    expect([...missing].sort(), `unregistered keys:\n${[...missing].sort().join('\n')}`).toEqual([]);
  });
});
