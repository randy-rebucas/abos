import { defineConfig } from 'vitest/config';

// Only the pure parts (src/lib/cart.ts) run under vitest; pages are checked by the build.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], environment: 'node' } });
