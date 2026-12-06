import { describe, expect, it } from 'vitest';
import {
  compatibilityFacts,
  CUSTOMER_AI_MAX_CAP,
  finalizeIdentification,
  formatMemberCode,
  isMemberCode,
  memberCode,
  updateCustomerAppSettingsRequest,
  usedCitations,
} from '../src/index.js';

/** Milestone 10b: member codes, customer AI settings and compatibility citations (ADR-037). */
describe('member codes', () => {
  it('accepts scanned and typed forms and normalizes them', () => {
    expect(memberCode.parse('MABCDEFGHJKMN')).toBe('MABCDEFGHJKMN');
    expect(memberCode.parse(' m-abcd-efgh-jkmn ')).toBe('MABCDEFGHJKMN');
    expect(formatMemberCode('MABCDEFGHJKMN')).toBe('M-ABCD-EFGH-JKMN');
  });

  it('refuses other codes, so a till search for a name or phone is not a member lookup', () => {
    expect(isMemberCode('MABCDEFGHJKM')).toBe(false); // too short
    expect(isMemberCode('MABCDEFGHJKMO')).toBe(false); // O is not in the alphabet
    expect(isMemberCode('PABCDEFGHJKMN')).toBe(false);
    expect(isMemberCode('Maria Santos')).toBe(false);
    expect(isMemberCode('09171234567')).toBe(false);
    expect(isMemberCode('M-ABCD-EFGH-JKMN')).toBe(true);
  });
});

describe('customer AI settings', () => {
  it('needs something to change and keeps the cap within bounds', () => {
    expect(updateCustomerAppSettingsRequest.safeParse({}).success).toBe(false);
    expect(updateCustomerAppSettingsRequest.safeParse({ aiEnabled: true }).success).toBe(true);
    expect(updateCustomerAppSettingsRequest.safeParse({ aiMonthlyCapCredits: 0 }).success).toBe(false);
    expect(
      updateCustomerAppSettingsRequest.safeParse({ aiMonthlyCapCredits: CUSTOMER_AI_MAX_CAP + 1 }).success,
    ).toBe(false);
  });
});

describe('compatibility citations', () => {
  it('has no facts without a published species', () => {
    expect(compatibilityFacts(null)).toBeNull();
  });

  it('cites only the facts the checks read, per subject', () => {
    const citation = (fact: string) => ({ fact, source: `Source for ${fact}`, url: null, note: null });
    const evaluation = {
      pairs: [{ checks: [{ facts: [{ subject: 'a', fact: 'temperament' }] }] }],
      subjects: [{ checks: [{ facts: [{ subject: 'b', fact: 'minTankLiters' }] }] }],
    } as unknown as Parameters<typeof usedCitations>[0];
    const cited = usedCitations(evaluation, [
      { key: 'a', species: { citations: [citation('temperament'), citation('diet')] } },
      { key: 'b', species: { citations: [citation('temperament'), citation('minTankLiters')] } },
      { key: 'c', species: null },
    ] as unknown as Parameters<typeof usedCitations>[1]);
    expect(cited.map((c) => `${c.subject}:${c.fact}`)).toEqual(['a:temperament', 'b:minTankLiters']);
  });
});

describe('identification notices by audience', () => {
  it('tells a keeper to ask the shop or a veterinarian, and staff to record an observation', () => {
    const output = {
      subject: 'fish' as const,
      imageQuality: 'good' as const,
      candidates: [],
      limitations: ['The fin rot looks advanced; treat with an antibiotic.'],
    };
    const shop = finalizeIdentification(output, () => null);
    const keeper = finalizeIdentification(output, () => null, { waterType: null, audience: 'customer' });
    expect(shop.limitations.join(' ')).toMatch(/record a health observation/);
    expect(keeper.limitations.join(' ')).toMatch(/ask your shop or an aquatic veterinarian/);
    expect(keeper.limitations.join(' ')).not.toMatch(/antibiotic|health observation/);
  });
});
