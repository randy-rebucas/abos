/**
 * Module boundaries (docs/architecture/overview.md §3). `pnpm depcheck` fails on a violation.
 */
module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'packages-do-not-import-apps',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'contracts-stay-isomorphic',
      comment: 'Contracts are shared with browsers: no server packages.',
      severity: 'error',
      from: { path: '^packages/contracts/src' },
      to: { path: '^packages/(database|security)|node_modules/(drizzle-orm|postgres)' },
    },
    {
      name: 'web-never-touches-the-database',
      severity: 'error',
      from: { path: '^apps/web-admin' },
      to: { path: '^packages/(database|security)|node_modules/(drizzle-orm|postgres|ioredis)' },
    },
    {
      name: 'common-is-shared-infrastructure',
      comment: 'apps/api/src/common must not depend on feature modules.',
      severity: 'error',
      from: { path: '^apps/api/src/common' },
      to: { path: '^apps/api/src/(identity|tenancy|access|audit|openapi)' },
    },
    {
      name: 'identity-is-below-tenancy',
      severity: 'error',
      from: { path: '^apps/api/src/identity' },
      to: { path: '^apps/api/src/(tenancy|access|audit)' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(dist|\\.next|node_modules)/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: { extensions: ['.ts', '.tsx', '.js', '.mjs'] },
  },
};
