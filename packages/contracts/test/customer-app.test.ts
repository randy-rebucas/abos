import { describe, expect, it } from 'vitest';
import {
  createReminderRequest,
  formatLinkCode,
  linkCode,
  linkShopUrl,
  nextReminderDue,
  zonedDate,
  zonedInstant,
} from '../src/index.js';

/** Milestone 10a: reminder times are local to the person's time zone (ADR-036). */
describe('nextReminderDue', () => {
  const manila = { everyDays: 1, times: ['08:00', '18:30'], startsOn: '2026-12-01', timeZone: 'Asia/Manila' };

  it('gives the next local time today, then tomorrow', () => {
    // 07:00 in Manila is 23:00 UTC the day before.
    expect(nextReminderDue(manila, new Date('2026-12-05T23:00:00Z')).toISOString()).toBe(
      '2026-12-06T00:00:00.000Z',
    );
    expect(nextReminderDue(manila, new Date('2026-12-06T00:00:00Z')).toISOString()).toBe(
      '2026-12-06T10:30:00.000Z',
    );
    expect(nextReminderDue(manila, new Date('2026-12-06T10:30:00Z')).toISOString()).toBe(
      '2026-12-07T00:00:00.000Z',
    );
  });

  it('counts every N days from the start date and waits for a future start', () => {
    const s = { everyDays: 7, times: ['09:00'], startsOn: '2026-12-03', timeZone: 'Asia/Manila' };
    // From Sunday 6 December, the next cycle day is Thursday 10 December.
    expect(nextReminderDue(s, new Date('2026-12-06T02:00:00Z')).toISOString()).toBe(
      '2026-12-10T01:00:00.000Z',
    );
    // Before the start: the start itself.
    expect(nextReminderDue(s, new Date('2026-11-01T00:00:00Z')).toISOString()).toBe(
      '2026-12-03T01:00:00.000Z',
    );
    // On a cycle day after its time: a week later.
    expect(nextReminderDue(s, new Date('2026-12-03T05:00:00Z')).toISOString()).toBe(
      '2026-12-10T01:00:00.000Z',
    );
  });

  it('follows daylight saving time in zones that have it', () => {
    const ny = { everyDays: 1, times: ['09:00'], startsOn: '2026-01-01', timeZone: 'America/New_York' };
    // 09:00 EST is 14:00 UTC; after the March change, 09:00 EDT is 13:00 UTC.
    expect(nextReminderDue(ny, new Date('2026-03-07T15:00:00Z')).toISOString()).toBe(
      '2026-03-08T13:00:00.000Z',
    );
    expect(nextReminderDue(ny, new Date('2026-03-06T15:00:00Z')).toISOString()).toBe(
      '2026-03-07T14:00:00.000Z',
    );
  });

  it('handles zones ahead of UTC near midnight', () => {
    const tokyo = { everyDays: 1, times: ['00:30'], startsOn: '2026-12-01', timeZone: 'Asia/Tokyo' };
    // 00:30 in Tokyo on 7 December is 15:30 UTC on 6 December.
    expect(nextReminderDue(tokyo, new Date('2026-12-06T15:00:00Z')).toISOString()).toBe(
      '2026-12-06T15:30:00.000Z',
    );
  });

  it('converts local dates and times', () => {
    expect(zonedInstant('2026-12-06', '08:00', 'Asia/Manila').toISOString()).toBe('2026-12-06T00:00:00.000Z');
    expect(zonedDate(new Date('2026-12-05T16:30:00Z'), 'Asia/Manila')).toBe('2026-12-06');
  });
});

describe('reminder requests', () => {
  const schedule = { everyDays: 1, times: ['08:00'], startsOn: '2026-12-06', timeZone: 'Asia/Manila' };

  it('needs a task and an aquarium for maintenance, and no task otherwise', () => {
    expect(
      createReminderRequest.safeParse({ kind: 'maintenance', title: 'Water change', schedule }).success,
    ).toBe(false);
    expect(
      createReminderRequest.safeParse({
        kind: 'maintenance',
        title: 'Water change',
        task: 'water_change',
        aquariumId: '01900000-0000-7000-8000-000000000000',
        schedule,
      }).success,
    ).toBe(true);
    expect(
      createReminderRequest.safeParse({ kind: 'feeding', title: 'Feed', task: 'feeding', schedule }).success,
    ).toBe(false);
  });

  it('refuses unknown time zones, bad times and repeated times', () => {
    const bad = (s: Record<string, unknown>) =>
      createReminderRequest.safeParse({ kind: 'feeding', title: 'Feed', schedule: { ...schedule, ...s } })
        .success;
    expect(bad({ timeZone: 'Mars/Olympus' })).toBe(false);
    expect(bad({ times: ['24:00'] })).toBe(false);
    expect(bad({ times: ['08:00', '08:00'] })).toBe(false);
    expect(bad({})).toBe(true);
  });
});

describe('shop link codes', () => {
  it('accepts the code however it is typed, and refuses look-alike letters', () => {
    expect(linkCode.parse('abcd-efgh')).toBe('ABCDEFGH');
    expect(linkCode.parse(' 2345 6789 ')).toBe('23456789');
    expect(linkCode.safeParse('ABCD-EFG0').success).toBe(false); // 0 is not in the alphabet
    expect(linkCode.safeParse('ABCDEFG').success).toBe(false);
    expect(formatLinkCode('ABCDEFGH')).toBe('ABCD-EFGH');
    expect(linkShopUrl('ABCDEFGH')).toBe('abos-customer://link-shop?code=ABCDEFGH');
  });
});
