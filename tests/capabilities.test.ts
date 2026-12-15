/**
 * The capability card must follow the workspace, not a hard-coded list.
 *
 * These assertions exist because the previous version drifted in exactly the way the
 * design document warns about: it advertised Gmail with no Gmail connected and hid
 * capabilities that were ready. A component test cannot catch that; a selector test can.
 */
import { describe, expect, it } from 'vitest';
import { allCapabilities, featuredCapabilities } from '../src/core/engine/capabilities';
import { INTENTS } from '../src/core/engine/intents';

const none = { isConnected: () => false };
const all = { isConnected: () => true };
const only = (...services: string[]) => ({ isConnected: (service: string) => services.includes(service) });

describe('featuredCapabilities', () => {
  it('shows exactly four rows at most', () => {
    expect(featuredCapabilities({ readiness: all })).toHaveLength(4);
    expect(featuredCapabilities({ readiness: none })).toHaveLength(4);
  });

  it('never offers a capability whose connector is not connected', () => {
    for (const readiness of [none, only('github'), only('gmail'), only('notion')]) {
      const shown = featuredCapabilities({ readiness });
      for (const intent of shown) {
        for (const required of intent.requires ?? []) {
          expect(readiness.isConnected(required), `${intent.id} needs ${required}`).toBe(true);
        }
      }
    }
  });

  it('takes at most one per category, so the screen is not four read operations', () => {
    const shown = featuredCapabilities({ readiness: all });
    const categories = shown.map((intent) => intent.category);
    expect(new Set(categories).size).toBe(categories.length);
  });

  it('changes when a connection appears — the whole point of the selector', () => {
    const withoutGithub = featuredCapabilities({ readiness: only('gmail', 'notion') }).map((intent) => intent.id);
    const withGithub = featuredCapabilities({ readiness: all }).map((intent) => intent.id);
    expect(withoutGithub).not.toContain('reviewPr');
    expect(withGithub).toContain('reviewPr');
  });

  it('falls back to local-only rows when nothing is connected, so every row can run', () => {
    for (const intent of featuredCapabilities({ readiness: none })) {
      expect(intent.requires ?? []).toEqual([]);
    }
  });

  it('is deterministic for the same inputs', () => {
    expect(featuredCapabilities({ readiness: all }).map((intent) => intent.id)).toEqual(
      featuredCapabilities({ readiness: all }).map((intent) => intent.id),
    );
  });
});

describe('allCapabilities', () => {
  it('splits every intent into ready or needs-connection, never both and never neither', () => {
    const groups = allCapabilities(only('github'));
    const seen = [...groups.ready.map((intent) => intent.id), ...groups.needsConnection.map((entry) => entry.intent.id)];
    expect(seen.sort()).toEqual(INTENTS.map((intent) => intent.id).sort());
  });

  it('names the missing connection for each blocked capability', () => {
    const groups = allCapabilities(none);
    const blocked = groups.needsConnection.find((entry) => entry.intent.id === 'triageInbox');
    expect(blocked?.requires).toEqual(['gmail']);
  });
});
