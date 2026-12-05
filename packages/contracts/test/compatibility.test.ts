import { describe, expect, it } from 'vitest';
import { type CompatibilityFacts, compatibilityRequest, evaluateCompatibility } from '../src/index.js';

// Fixture profiles for the rule engine; not species knowledge.
const base: CompatibilityFacts = {
  group: 'freshwater_fish',
  waterType: 'freshwater',
  temperature: { min: 22, max: 27 },
  ph: { min: 6.5, max: 7.5 },
  hardness: null,
  salinity: null,
  diet: 'omnivore',
  temperament: 'peaceful',
  adultSizeCm: 4,
  minTankLiters: null,
  minGroupSize: null,
  reefSafe: null,
};
const s = (key: string, facts: Partial<CompatibilityFacts> | null, quantity: number | null = null) => ({
  key,
  name: key,
  quantity,
  facts: facts === null ? null : { ...base, ...facts },
});

describe('compatibility engine', () => {
  it('refuses the same subject twice', () => {
    expect(() => evaluateCompatibility([s('a', {}), s('a', {})])).toThrow(/Duplicate/);
  });

  it('assesses salinity only when both live in salt water, and never lets an optional gap decide', () => {
    const brackish = { waterType: 'brackish' as const, group: 'brackish_fish' as const };
    const r = evaluateCompatibility([s('a', brackish), s('b', brackish)]);
    expect(r.pairs[0]!.checks.find((c) => c.check === 'salinity')!.status).toBe('not_assessed');
    expect(r.verdict).toBe('compatible');
    const fresh = evaluateCompatibility([s('a', {}), s('b', {})]);
    expect(fresh.pairs[0]!.checks.some((c) => c.check === 'salinity')).toBe(false);
  });

  it('reads only the facts each check names, for citations', () => {
    const r = evaluateCompatibility([s('a', {}), s('b', { adultSizeCm: 20, diet: 'carnivore' })]);
    const predation = r.pairs[0]!.checks.find((c) => c.check === 'predation')!;
    expect(predation.status).toBe('conflict');
    expect(predation.facts).toEqual([
      { subject: 'a', fact: 'adult_size' },
      { subject: 'b', fact: 'adult_size' },
      { subject: 'b', fact: 'diet' },
    ]);
  });

  it('skips temperament and predation for plants and corals', () => {
    const plant = { group: 'aquatic_plant' as const, temperament: null, diet: null, adultSizeCm: null };
    const r = evaluateCompatibility([s('p', plant), s('f', { diet: 'carnivore' })]);
    const keys = r.pairs[0]!.checks.map((c) => c.check);
    expect(keys).toContain('plants');
    expect(keys).not.toContain('temperament');
    expect(keys).not.toContain('predation');
    expect(r.verdict).toBe('compatible');
  });

  it('needs two species, or a tank', () => {
    const id = '0190a000-0000-7000-8000-000000000001';
    expect(compatibilityRequest.safeParse({ items: [{ speciesId: id }] }).success).toBe(false);
    expect(compatibilityRequest.safeParse({ items: [{ speciesId: id }], tankId: id }).success).toBe(true);
    expect(compatibilityRequest.safeParse({ items: [] }).success).toBe(false);
  });
});
