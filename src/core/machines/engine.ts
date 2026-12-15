/**
 * Tiny deterministic state-machine kernel.
 *
 * Every lifecycle in the product (§2.5, five machine kinds / six diagrams) is
 * expressed as a transition table instead of ad-hoc if/else in components. That
 * buys three things the spec asks for: exhaustive test coverage per edge
 * (§14.3), a single place to reason about illegal moves, and a machine-readable
 * edge set that CI can diff against the design document itself.
 */

export interface Transition<Ctx> {
  from: string;
  event: string;
  to: string;
  /** Guard runs before the move; first matching transition in table order wins. */
  when?: (ctx: Ctx) => boolean;
  /** Human note used by tests and the in-app state inspector. */
  label?: string;
}

export interface MachineDef<Ctx> {
  id: string;
  /** Human title for diagnostics. */
  title: string;
  /** Sentinel for §diagram `[*] -->`. */
  initial: string;
  /** Sentinel for `--> [*]`. */
  terminal: string;
  states: readonly string[];
  transitions: readonly Transition<Ctx>[];
}

export const INITIAL = '__init';
export const TERMINAL = '__end';

export interface SendResult<Ctx> {
  ok: boolean;
  from: string;
  event: string;
  to: string;
  transition?: Transition<Ctx>;
}

export interface Machine<Ctx> {
  def: MachineDef<Ctx>;
  initial: string;
  /** All (from,to) pairs, de-duplicated — the edge set CI compares to the spec. */
  edges: { from: string; to: string }[];
  eventsFrom: (state: string) => string[];
  find: (state: string, event: string, ctx: Ctx) => Transition<Ctx> | undefined;
  send: (state: string, event: string, ctx: Ctx) => SendResult<Ctx>;
  can: (state: string, event: string, ctx: Ctx) => boolean;
  isTerminal: (state: string) => boolean;
  assertComplete: (ctx: Ctx) => string[];
}

export class IllegalTransitionError extends Error {
  constructor(
    readonly machineId: string,
    readonly from: string,
    readonly event: string,
  ) {
    super(`[${machineId}] illegal transition: ${from} --${event}--> ?`);
    this.name = 'IllegalTransitionError';
  }
}

export function createMachine<Ctx>(def: MachineDef<Ctx>): Machine<Ctx> {
  const byState = new Map<string, Transition<Ctx>[]>();
  for (const t of def.transitions) {
    const list = byState.get(t.from);
    if (list) list.push(t);
    else byState.set(t.from, [t]);
  }

  const edgeKeys = new Set<string>();
  const edges: { from: string; to: string }[] = [];
  for (const t of def.transitions) {
    const key = `${t.from}->${t.to}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    edges.push({ from: t.from, to: t.to });
  }

  function find(state: string, event: string, ctx: Ctx): Transition<Ctx> | undefined {
    const candidates = byState.get(state) ?? [];
    for (const t of candidates) {
      if (t.event !== event) continue;
      if (t.when && !t.when(ctx)) continue;
      return t;
    }
    return undefined;
  }

  function send(state: string, event: string, ctx: Ctx): SendResult<Ctx> {
    const transition = find(state, event, ctx);
    if (!transition) return { ok: false, from: state, event, to: state };
    return { ok: true, from: state, event, to: transition.to, transition };
  }

  return {
    def,
    initial: def.initial,
    edges,
    eventsFrom: (state) => [...new Set((byState.get(state) ?? []).map((t) => t.event))],
    find,
    send,
    can: (state, event, ctx) => Boolean(find(state, event, ctx)),
    isTerminal: (state) => state === def.terminal,
    /**
     * Reports states that can never be left and are not declared terminal —
     * the exact class of bug the five-round review kept finding in §2.5.
     */
    assertComplete: () => {
      const problems: string[] = [];
      for (const state of def.states) {
        const outs = byState.get(state) ?? [];
        if (state === def.terminal) continue;
        if (outs.length === 0) problems.push(`dead-end state: ${state}`);
      }
      return problems;
    },
  };
}

/** Convenience: transition rows in a compact literal form. */
export function t<Ctx>(
  from: string,
  event: string,
  to: string,
  label?: string,
  when?: (ctx: Ctx) => boolean,
): Transition<Ctx> {
  return when ? { from, event, to, label, when } : { from, event, to, label };
}
