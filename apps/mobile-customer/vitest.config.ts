import { defineConfig } from 'vitest/config';

// Only the pure parts (src/lib/client.ts, src/lib/forms.ts) run under vitest; screens need a device.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], environment: 'node' } });
