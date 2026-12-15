/**
 * Colour maths for the accessibility guarantees the spec makes.
 *
 * §5.2: small text must reach WCAG AA (4.5:1) and a user-chosen accent colour has
 * to be validated *before* it is applied — so the check has to exist in code, not
 * in the design file.
 */

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb | null {
  const value = hex.trim().replace(/^#/, '');
  if (value.length === 3) {
    const [r, g, b] = value.split('') as [string, string, string];
    return [parseInt(r + r, 16), parseInt(g + g, 16), parseInt(b + b, 16)];
  }
  if (value.length !== 6 || !/^[0-9a-f]{6}$/i.test(value)) return null;
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
}

export function rgbToHex([r, g, b]: Rgb): string {
  const to = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`.toUpperCase();
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb: Rgb): number {
  const [r, g, b] = rgb;
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2.1 contrast ratio, 1..21. */
export function contrastRatio(foreground: string, background: string): number {
  const fg = hexToRgb(foreground);
  const bg = hexToRgb(background);
  if (!fg || !bg) return 1;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export const AA_NORMAL = 4.5;
export const AA_LARGE = 3;
export const AAA_NORMAL = 7;

export interface ContrastReport {
  ratio: number;
  passesAA: boolean;
  passesAALarge: boolean;
  passesAAA: boolean;
  /** Text colour that should be used on top of this accent. */
  foreground: string;
}

/**
 * Reports the accent against both theme surfaces.
 *
 * Note the hard constraint found while building Settings → Appearance: one accent
 * token cannot reach AA 4.5:1 against a near-white *and* a near-black surface at
 * the same time (that would need luminance ≤ 0.174 and ≥ 0.214 simultaneously).
 * So `passesAA` here means "passes on both" — which is only reachable by dark or
 * light-only colours — while `passesAnyTheme` is the practical gate. The UI
 * validates against the active theme and warns about the other; a proper fix is
 * two accent tokens (see docs/DECISIONS.md D-11).
 */
export function evaluateAccent(accent: string, surfaces: { light: string; dark: string }): ContrastReport & {
  onLight: ContrastReport;
  onDark: ContrastReport;
  passesAnyTheme: boolean;
} {
  const ratio = contrastRatio(accent, '#ffffff');
  const foreground = ratio >= 4.5 ? '#ffffff' : '#000000';
  const onLight: ContrastReport = {
    ratio: contrastRatio(accent, surfaces.light),
    passesAA: contrastRatio(accent, surfaces.light) >= AA_NORMAL,
    passesAALarge: contrastRatio(accent, surfaces.light) >= AA_LARGE,
    passesAAA: contrastRatio(accent, surfaces.light) >= AAA_NORMAL,
    foreground: contrastRatio('#ffffff', accent) >= contrastRatio('#000000', accent) ? '#ffffff' : '#000000',
  };
  const onDark: ContrastReport = {
    ratio: contrastRatio(accent, surfaces.dark),
    passesAA: contrastRatio(accent, surfaces.dark) >= AA_NORMAL,
    passesAALarge: contrastRatio(accent, surfaces.dark) >= AA_LARGE,
    passesAAA: contrastRatio(accent, surfaces.dark) >= AAA_NORMAL,
    foreground: onLight.foreground,
  };
  return {
    ratio,
    passesAA: onLight.passesAA && onDark.passesAA,
    passesAALarge: onLight.passesAALarge && onDark.passesAALarge,
    passesAAA: onLight.passesAAA && onDark.passesAAA,
    passesAnyTheme: onLight.passesAA || onDark.passesAA,
    foreground,
    onLight,
    onDark,
  };
}

/** Darken or lighten until the minimum ratio against a surface is met. */
export function adjustForContrast(accent: string, background: string, min = AA_NORMAL): string {
  const rgb = hexToRgb(accent);
  if (!rgb) return accent;
  let current = [...rgb] as Rgb;
  const bgLum = relativeLuminance(hexToRgb(background) ?? [255, 255, 255]);
  const lighten = bgLum < 0.5;
  for (let step = 0; step < 40; step += 1) {
    if (contrastRatio(rgbToHex(current), background) >= min) break;
    current = current.map((value) => (lighten ? Math.min(255, value + 8) : Math.max(0, value - 8))) as Rgb;
  }
  return rgbToHex(current);
}

export const ACCENT_PRESETS = [
  { id: 'blue', value: '#2563EB', labelKey: 'accent.blue' },
  { id: 'indigo', value: '#4F46E5', labelKey: 'accent.indigo' },
  { id: 'teal', value: '#0F766E', labelKey: 'accent.teal' },
  { id: 'green', value: '#15803D', labelKey: 'accent.green' },
  { id: 'amber', value: '#B45309', labelKey: 'accent.amber' },
  { id: 'rose', value: '#BE123C', labelKey: 'accent.rose' },
  { id: 'slate', value: '#475569', labelKey: 'accent.slate' },
] as const;
