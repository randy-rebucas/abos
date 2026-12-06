import { describe, expect, it } from 'vitest';
import {
  commandAck,
  createOutputRequest,
  DEVICE_TOPIC,
  deviceStatusMessage,
  deviceTopic,
  firmwareStatus,
  scheduleRequest,
  sendCommandRequest,
  updateOutputRequest,
} from '../src/index.js';

const id = '0193a8a0-0000-7000-8000-000000000003';

describe('equipment control (Milestone 12b)', () => {
  it('fills safe defaults for outputs and refuses limits past the hard limits', () => {
    expect(createOutputRequest.parse({ kind: 'feeder', key: 'feeder', name: 'Feeder' })).toEqual({
      kind: 'feeder',
      key: 'feeder',
      name: 'Feeder',
      maxPortions: 2,
      dailyPortions: 4,
    });
    expect(createOutputRequest.parse({ kind: 'pump', key: 'p1', name: 'Pump' })).toMatchObject({
      minSwitchSeconds: 120,
    });
    const bad = [
      { kind: 'light', key: 'l', name: 'L', maxBrightness: 0 },
      { kind: 'light', key: 'Light 1', name: 'L' },
      { kind: 'feeder', key: 'f', name: 'F', maxPortions: 11 },
      { kind: 'feeder', key: 'f', name: 'F', maxPortions: 4, dailyPortions: 3 },
      { kind: 'pump', key: 'p', name: 'P', minSwitchSeconds: 10 },
      { kind: 'heater', key: 'h', name: 'Heater' },
    ];
    for (const b of bad) expect(createOutputRequest.safeParse(b).success, JSON.stringify(b)).toBe(false);
    // A PATCH applies no defaults.
    expect(updateOutputRequest.parse({ name: 'New' })).toEqual({ name: 'New' });
  });

  it('accepts only the commands a person may send', () => {
    expect(
      sendCommandRequest.safeParse({ kind: 'light.set', outputId: id, on: true, brightness: 50 }).success,
    ).toBe(true);
    expect(
      sendCommandRequest.safeParse({ kind: 'light.set', outputId: id, on: true, brightness: 101 }).success,
    ).toBe(false);
    expect(sendCommandRequest.safeParse({ kind: 'feeder.dispense', outputId: id, portions: 0 }).success).toBe(
      false,
    );
    expect(sendCommandRequest.safeParse({ kind: 'pump.set', outputId: id }).success).toBe(false);
    expect(sendCommandRequest.safeParse({ kind: 'config.apply', outputId: id }).success).toBe(false);
  });

  it('validates schedules', () => {
    const light = { outputId: id, on: '08:00', off: '20:00', brightness: 80 };
    expect(scheduleRequest.safeParse({ lights: [light], feedings: [] }).success).toBe(true);
    expect(scheduleRequest.safeParse({ lights: [{ ...light, off: '08:00' }], feedings: [] }).success).toBe(
      false,
    );
    expect(scheduleRequest.safeParse({ lights: [{ ...light, on: '24:00' }], feedings: [] }).success).toBe(
      false,
    );
    expect(
      scheduleRequest.safeParse({
        lights: [],
        feedings: Array.from({ length: 49 }, () => ({ outputId: id, at: '08:00', portions: 1 })),
      }).success,
    ).toBe(false);
  });

  it('reads acknowledgments and output states from devices', () => {
    expect(commandAck.safeParse({ id, result: 'done', state: { on: true, brightness: 40 } }).success).toBe(
      true,
    );
    expect(commandAck.safeParse({ id, result: 'ok' }).success).toBe(false);
    const status = deviceStatusMessage.parse({
      outputs: { light1: { on: true, brightness: 40 }, pump1: { override: true } },
      configVersion: 3,
    });
    expect(status.outputs?.pump1).toEqual({ override: true });
    expect(
      deviceStatusMessage.safeParse({
        outputs: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`o${i}`, { on: true }])),
      }).success,
    ).toBe(false);
  });

  it('routes command topics', () => {
    const t = '0193a8a0-0000-7000-8000-000000000001';
    const d = '0193a8a0-0000-7000-8000-000000000002';
    expect(deviceTopic(t, d, 'commands')).toBe(`abos/${t}/devices/${d}/commands`);
    expect(DEVICE_TOPIC.exec(deviceTopic(t, d, 'commands/ack'))?.slice(1)).toEqual([t, d, 'commands/ack']);
    // The gateway never reads its own commands back.
    expect(DEVICE_TOPIC.test(deviceTopic(t, d, 'commands'))).toBe(false);
  });

  it('compares firmware versions exactly', () => {
    expect(firmwareStatus(null, '1.0')).toBe('unknown');
    expect(firmwareStatus('1.0', null)).toBe('no_approval');
    expect(firmwareStatus(' 1.0 ', '1.0')).toBe('approved');
    expect(firmwareStatus('1.0.1', '1.0')).toBe('differs');
  });
});
