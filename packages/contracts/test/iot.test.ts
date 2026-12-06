import { describe, expect, it } from 'vitest';
import {
  DEVICE_TOPIC,
  METRICS,
  normalizeTelemetry,
  recordCalibrationRequest,
  sensorLimit,
  seriesResolution,
  telemetryMessage,
  WATER_PARAMETERS,
} from '../src/index.js';

const NOW = new Date('2026-12-06T08:00:00.000Z');

describe('device telemetry (Milestone 12a)', () => {
  it('converts accepted units to the canonical unit', () => {
    const out = normalizeTelemetry(
      {
        readings: [
          { metric: 'temperature', value: 77, unit: 'degF' },
          { metric: 'temperature', value: 298.15, unit: 'K', at: '2026-12-06T07:59:00.000Z' },
          { metric: 'flow', value: 600, unit: 'L/h' },
          { metric: 'conductivity', value: 1.5, unit: 'mS / cm' },
          { metric: 'dissolved_oxygen', value: 7, unit: 'ppm' },
        ],
      },
      NOW,
    );
    expect(out.rejected).toEqual([]);
    expect(out.accepted.map((r) => [r.metric, r.value, r.rawUnit])).toEqual([
      ['temperature', 25, 'degF'],
      ['temperature', 25, 'K'],
      ['flow', 10, 'L/h'],
      ['conductivity', 1500, 'mS / cm'],
      ['dissolved_oxygen', 7, 'ppm'],
    ]);
    expect(out.accepted[0]!.measuredAt).toBe(NOW.toISOString());
  });

  it('takes the short form in canonical units, with the message time', () => {
    const out = normalizeTelemetry({ values: { PH: 7.2, leak: 0 }, at: '2026-12-06T07:58:00.000Z' }, NOW);
    expect(out.accepted).toEqual([
      { metric: 'ph', value: 7.2, rawValue: 7.2, rawUnit: 'pH', measuredAt: '2026-12-06T07:58:00.000Z' },
      { metric: 'leak', value: 0, rawValue: 0, rawUnit: 'state', measuredAt: '2026-12-06T07:58:00.000Z' },
    ]);
  });

  it('refuses impossible values, a clock ahead, old buffers, unknown metrics or units, and repeats', () => {
    const out = normalizeTelemetry(
      {
        readings: [
          { metric: 'ph', value: 14.5 },
          { metric: 'leak', value: 0.5 },
          { metric: 'temperature', value: 25, at: '2026-12-06T08:02:01.000Z' },
          { metric: 'temperature', value: 25, at: '2026-12-06T08:01:59.000Z' },
          { metric: 'temperature', value: 25, at: '2026-12-03T07:59:59.000Z' },
          { metric: 'ozone', value: 1 },
          { metric: 'salinity', value: 35, unit: 'ppt' },
          { metric: 'temperature', value: 25.5, at: '2026-12-06T08:01:59.000Z' },
        ],
      },
      NOW,
    );
    expect(out.accepted.map((r) => r.measuredAt)).toEqual(['2026-12-06T08:01:59.000Z']);
    expect(out.rejected.map((r) => r.reason)).toEqual([
      'out_of_physical_range',
      'out_of_physical_range',
      'clock_skew',
      'too_old',
      'unknown_metric',
      'unknown_unit',
      'duplicate',
    ]);
  });

  it('keeps water metrics on the same scale as water tests', () => {
    for (const [k, info] of Object.entries(WATER_PARAMETERS)) {
      const m = METRICS[k as keyof typeof METRICS];
      expect([m.unit, m.min, m.max, m.judge]).toEqual([info.unit, info.min, info.max, 'water']);
    }
  });

  it('validates messages, calibrations, limits and topics', () => {
    expect(telemetryMessage.safeParse({}).success).toBe(false);
    expect(telemetryMessage.safeParse({ values: {} }).success).toBe(false);
    expect(
      telemetryMessage.safeParse({ readings: Array.from({ length: 51 }, () => ({ metric: 'ph', value: 7 })) })
        .success,
    ).toBe(false);
    expect(
      recordCalibrationRequest.safeParse({ metric: 'ph', referenceValue: 7, measuredValue: 6.9 }).success,
    ).toBe(true);
    expect(
      recordCalibrationRequest.safeParse({ metric: 'ph', referenceValue: 7, measuredValue: 4 }).success,
    ).toBe(false);
    expect(
      recordCalibrationRequest.safeParse({ metric: 'leak', referenceValue: 0, measuredValue: 0 }).success,
    ).toBe(false);
    expect(sensorLimit.safeParse({ metric: 'water_level', min: 80, max: null }).success).toBe(true);
    expect(sensorLimit.safeParse({ metric: 'water_level', min: null, max: null }).success).toBe(false);
    expect(sensorLimit.safeParse({ metric: 'ph', min: 6, max: 8 }).success).toBe(false);
    const t = '0193a8a0-0000-7000-8000-000000000001';
    const d = '0193a8a0-0000-7000-8000-000000000002';
    expect(DEVICE_TOPIC.exec(`abos/${t}/devices/${d}/telemetry`)?.slice(1)).toEqual([t, d, 'telemetry']);
    expect(DEVICE_TOPIC.test(`abos/${t}/devices/${d}/commands`)).toBe(false);
  });

  it('picks the stored resolution for a period', () => {
    const from = new Date('2026-12-01T00:00:00Z');
    expect(seriesResolution('auto', from, new Date('2026-12-02T00:00:00Z'))).toBe('raw');
    expect(seriesResolution('auto', from, new Date('2027-01-30T00:00:00Z'))).toBe('hour');
    expect(seriesResolution('auto', from, new Date('2027-06-01T00:00:00Z'))).toBe('day');
    expect(seriesResolution('day', from, new Date('2026-12-02T00:00:00Z'))).toBe('day');
  });
});
