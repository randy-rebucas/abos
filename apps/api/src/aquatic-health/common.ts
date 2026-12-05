export { idCursor, iso, pastMoment } from '../tanks/common.js';

/** Health records and treatments (spec §3.5) are the `health` plan feature. */
export const HEALTH = { feature: 'health' } as const;
export const HEALTH_READ = ['health.read', 'health.record', 'health.treat'] as const;
