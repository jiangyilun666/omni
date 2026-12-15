# RFC-002 · Validating the accent colour per theme, not against both

| | |
|---|---|
| Status | **Accepted** |
| Date | 2026-12-13 |
| Author | Engineering, during V1 build |
| Affects | §5.2 (colour system), §6.11 (settings → appearance), `src/lib/contrast.ts`, `src/features/settings/sections/Personal.tsx` |
| Requires PRD edit | §5.2 (one sentence) |

## Problem

§5.2 requires that a user-chosen accent colour is validated in real time and
*"不达标禁止应用"* (must not be applied when it fails contrast). The dark theme is a
separate surface (`#171717` / `#1F1F1F`), so the natural reading is that the accent
must satisfy AA (4.5:1) against **both** the light and the dark surface.

That requirement is unsatisfiable. Contrast 4.5:1 against `#FAFAF9` needs relative
luminance **≤ 0.174**; against `#171717` it needs **≥ 0.214**. A single colour cannot
be in both ranges. Checked against the product's own default: `#2563EB` measures
**5.17:1** on the light surface and **2.87:1** on the dark one. Under the strict
reading the shipped default would be rejected — the rule forbids its own example.

Any implementation that "passes" both is either measuring the wrong thing or has one
accent token silently overridden per theme, which is a *two-token* design pretending
to be one.

## Decision

1. Validate against the **active theme's surface**, and show both ratios.
2. When the other theme would fail, apply the colour but show an explicit warning
   naming the failing theme and the measured ratio (still a refusal to *hide* the
   problem, just not a refusal to apply in the theme the user is looking at).
3. Expose `passesAnyTheme` on the report so callers do not have to know the maths,
   and keep `passesAA` meaning "both themes" so the impossible case stays visible
   in the API instead of being defined away.
4. The **proper** fix — two accent tokens (`accentLight`, `accentDark`) in
   `AppSettings` — is recorded as a V1.1 item. It is a data-model change, not a
   validation tweak, and it should be decided by design (do we want one brand colour
   or two?) rather than smuggled in by engineering.

## Consequences

- The default `#2563EB` is accepted in light mode (5.17:1) and warns in dark mode.
- A user who picks a colour that only works on dark surfaces sees the warning
  immediately and can pick again — the failure is legible instead of silent.
- `evaluateAccent()` documents why `passesAA` is unreachable for most colours; a
  future two-token model simply passes the relevant surface to the same function.

## PRD edit (proposed)

> §5.2 增加一句：「对比度校验以**当前主题**的表面为基准；另一主题不达标时实时提示并给出实测比值（单强调色无法同时满足两主题 AA 为数学必然，见 RFC-002）。双强调色 token 列为 V1.1 议题。」

## Implementation

- `src/lib/contrast.ts` — `evaluateAccent()` returns `onLight` / `onDark` / `passesAnyTheme`, with the arithmetic in a comment.
- `src/features/settings/sections/Personal.tsx` — blocks on the active theme, warns on the other, shows both ratios.
- `docs/DECISIONS.md` D-11 records the decision; this RFC is the reasoning of record.
