import { defineConfig } from 'vitest/config';

// Only the pure parts in src/lib (client, outbox, work) run under vitest; screens need a device.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], environment: 'node' } });
