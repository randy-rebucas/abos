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
      to: {
        path: '^apps/api/src/(identity|tenancy|access|audit|openapi|billing|catalog|platform|inventory|procurement|imports|pos|crm|finance|knowledge|tanks|livestock|aquatic-health|breeding|ai|assistants|customer-app|services|commerce|iot)',
      },
    },
    {
      name: 'ai-confirms-through-the-owning-module',
      comment:
        'AI (Milestone 8a, ADR-032) never writes business data itself: a confirmed proposal goes through the owning module (procurement for purchase-order drafts; health observations for the health assistant, Milestone 9a). Business modules do not depend on ai; knowledge uses the runner for search embeddings.',
      severity: 'error',
      from: { path: '^apps/api/src/ai' },
      to: {
        path: '^apps/api/src/(identity|tenancy|access|catalog|inventory|imports|pos|crm|finance|knowledge|tanks|livestock|aquatic-health|breeding|assistants)',
        pathNot: '^apps/api/src/aquatic-health/observations\\.ts$',
      },
    },
    {
      name: 'only-knowledge-and-platform-use-ai',
      severity: 'error',
      from: {
        path: '^apps/api/src/(tenancy|access|audit|catalog|billing|inventory|procurement|imports|pos|crm|finance|tanks|aquatic-health|breeding)',
      },
      to: { path: '^apps/api/src/ai' },
    },
    {
      name: 'livestock-uses-only-the-ai-runner',
      comment:
        'Identification and compatibility explanations (Milestone 8b, ADR-033) are livestock features that call a model, so they go through the runner (switches, plan, credits, request log). Nothing else in ai is theirs to use.',
      severity: 'error',
      from: { path: '^apps/api/src/livestock' },
      to: { path: '^apps/api/src/ai', pathNot: '^apps/api/src/ai/runner\\.ts$' },
    },
    {
      name: 'assistants-use-the-runner-and-proposals',
      comment:
        'The assistants (Milestones 9a and 9b, ADR-034, ADR-035) call models through the runner and propose through ai_proposals; nothing else in ai is theirs to use.',
      severity: 'error',
      from: { path: '^apps/api/src/assistants' },
      to: { path: '^apps/api/src/ai', pathNot: '^apps/api/src/ai/(runner|proposals)\\.ts$' },
    },
    {
      name: 'assistants-only-read',
      comment:
        'Assistants read records (knowledge retrieval, the tank water view, the compatibility rules, fixed analytics SQL under RLS) and never call services that change business data; their one change, a health observation, is a proposal a person confirms.',
      severity: 'error',
      from: { path: '^apps/api/src/assistants' },
      to: {
        path: '^apps/api/src/(identity|tenancy|access|billing|catalog|platform|inventory|procurement|imports|pos|crm|finance|livestock|aquatic-health|breeding)',
        pathNot: '^apps/api/src/livestock/compatibility\\.ts$',
      },
    },
    {
      name: 'nothing-depends-on-assistants',
      severity: 'error',
      from: { path: '^apps/api/src', pathNot: '^apps/api/src/(assistants/|app\\.ts$|openapi/)' },
      to: { path: '^apps/api/src/assistants' },
    },
    {
      name: 'customer-app-stands-apart',
      comment:
        'Customer data is owned by the customer, not a shop (ADR-008, ADR-036): the customer app module reads published species knowledge and nothing else of the business modules, and no business module reads customer data except through it. Customer AI (Milestone 10b, ADR-037) reuses the platform switches and gateway token from ai/runner, published-knowledge retrieval, and the identification and compatibility prompts and wording helpers; it reads no business data through them.',
      severity: 'error',
      from: { path: '^apps/api/src/customer-app' },
      to: {
        path: '^apps/api/src/(identity|tenancy|access|audit|billing|catalog|platform|inventory|procurement|imports|pos|crm|finance|knowledge|tanks|livestock|aquatic-health|breeding|ai|assistants|services)',
        pathNot:
          '^apps/api/src/(knowledge/(species|documents)|ai/runner|livestock/(identification|compatibility))\\.ts$',
      },
    },
    {
      name: 'nothing-depends-on-customer-app',
      severity: 'error',
      from: { path: '^apps/api/src', pathNot: '^apps/api/src/(customer-app/|app\\.ts$|openapi/)' },
      to: { path: '^apps/api/src/customer-app' },
    },
    {
      name: 'identity-is-below-tenancy',
      severity: 'error',
      from: { path: '^apps/api/src/identity' },
      to: { path: '^apps/api/src/(tenancy|access|audit|billing|catalog|platform)' },
    },
    {
      name: 'billing-is-below-business-modules',
      comment: 'Entitlements are read by tenancy, catalog and platform; billing depends on none of them.',
      severity: 'error',
      from: { path: '^apps/api/src/billing' },
      to: { path: '^apps/api/src/(tenancy|access|catalog|platform)' },
    },
    {
      name: 'tenant-modules-do-not-use-the-control-plane',
      severity: 'error',
      from: {
        path: '^apps/api/src/(tenancy|access|audit|catalog|billing|inventory|procurement|imports|pos|crm|finance|knowledge|tanks|livestock|aquatic-health|breeding|ai|assistants|customer-app|services|commerce|iot)',
      },
      to: { path: '^apps/api/src/platform' },
    },
    {
      name: 'catalog-is-below-stock',
      comment: 'Stock and procurement build on the catalog, never the other way round.',
      severity: 'error',
      from: { path: '^apps/api/src/catalog' },
      to: { path: '^apps/api/src/(inventory|procurement|imports|pos|crm)' },
    },
    {
      name: 'inventory-owns-the-ledger',
      comment:
        'Procurement posts stock through the inventory ledger service (ADR-004); inventory never depends on procurement.',
      severity: 'error',
      from: { path: '^apps/api/src/inventory' },
      to: { path: '^apps/api/src/(procurement|imports|pos|crm|services)' },
    },
    {
      name: 'procurement-does-not-use-imports',
      severity: 'error',
      from: { path: '^apps/api/src/procurement' },
      to: { path: '^apps/api/src/imports' },
    },
    {
      name: 'pos-sells-through-the-ledger',
      comment:
        'The POS takes stock out through the inventory ledger service; procurement and imports never depend on the POS.',
      severity: 'error',
      from: { path: '^apps/api/src/(procurement|imports)' },
      to: { path: '^apps/api/src/pos' },
    },
    {
      name: 'pos-does-not-use-procurement-or-imports',
      severity: 'error',
      from: { path: '^apps/api/src/pos' },
      to: { path: '^apps/api/src/(procurement|imports)' },
    },
    {
      name: 'crm-is-below-the-till',
      comment:
        'Customers, loyalty, accounts and price lists are used by the POS and imports; crm never depends on them or on stock modules (ADR-024).',
      severity: 'error',
      from: { path: '^apps/api/src/crm' },
      to: { path: '^apps/api/src/(pos|imports|inventory|procurement)' },
    },
    {
      name: 'finance-is-below-the-documents',
      comment:
        'Documents post their journal entries through finance/posting (ADR-025); finance reads their tables but never imports their modules.',
      severity: 'error',
      from: { path: '^apps/api/src/finance' },
      to: {
        path: '^apps/api/src/(pos|crm|inventory|procurement|imports|livestock|tanks|knowledge|aquatic-health|breeding|services)',
      },
    },
    {
      name: 'knowledge-is-below-livestock',
      comment:
        'Livestock builds on tanks and global species knowledge (overview §3); neither depends on livestock, and knowledge depends on nothing aquatic.',
      severity: 'error',
      from: { path: '^apps/api/src/(knowledge|tanks)' },
      to: {
        path: '^apps/api/src/(livestock|inventory|procurement|pos|crm|imports|aquatic-health|breeding|services)',
      },
    },
    {
      name: 'knowledge-does-not-use-tanks',
      severity: 'error',
      from: { path: '^apps/api/src/knowledge' },
      to: { path: '^apps/api/src/tanks' },
    },
    {
      name: 'livestock-owns-its-ledger',
      comment:
        'POS, procurement and breeding post livestock through the livestock ledger service (ADR-004); livestock never depends on them.',
      severity: 'error',
      from: { path: '^apps/api/src/livestock' },
      to: { path: '^apps/api/src/(pos|procurement|imports|crm|inventory|aquatic-health|breeding)' },
    },
    {
      name: 'health-treats-through-the-ledgers',
      comment:
        'Health (Milestone 7a) uses livestock, tanks, knowledge, the inventory ledger and finance posting; the till, purchasing and customers never depend on it, nor it on them.',
      severity: 'error',
      from: { path: '^apps/api/src/aquatic-health' },
      to: { path: '^apps/api/src/(pos|procurement|imports|crm|platform)' },
    },
    {
      name: 'breeding-builds-on-the-ledgers',
      comment:
        'Breeding (Milestone 7b) uses livestock, tanks, the inventory ledger and finance posting; health posts treatment costs through its fry ledger. Breeding never depends on health, the till, purchasing or customers, and none of those but health depends on breeding.',
      severity: 'error',
      from: { path: '^apps/api/src/breeding' },
      to: { path: '^apps/api/src/(aquatic-health|pos|procurement|imports|crm|platform)' },
    },
    {
      name: 'only-health-uses-breeding',
      severity: 'error',
      from: { path: '^apps/api/src/(pos|procurement|imports|crm|inventory)' },
      to: { path: '^apps/api/src/breeding' },
    },
    {
      name: 'services-build-on-the-ledgers',
      comment:
        'Aquarium services (Milestone 11a, ADR-038) use the CRM tables, published water profiles, the inventory ledger and finance posting. They never call the till, purchasing, livestock, health, breeding or AI modules.',
      severity: 'error',
      from: { path: '^apps/api/src/services' },
      to: {
        path: '^apps/api/src/(pos|procurement|imports|livestock|aquatic-health|breeding|ai|assistants|platform|tanks)',
      },
    },
    {
      name: 'the-till-uses-only-service-bills',
      comment:
        'A service bill is charged at the till (ADR-038): the POS loads and charges bills through services/bills.ts and nothing else; no other module depends on services.',
      severity: 'error',
      from: { path: '^apps/api/src', pathNot: '^apps/api/src/(services/|app\\.ts$|openapi/)' },
      to: { path: '^apps/api/src/services', pathNot: '^apps/api/src/services/bills\\.ts$' },
    },
    {
      name: 'the-till-uses-only-commerce-till',
      comment:
        'An online order is handed over at the till (ADR-039): the POS prices and hands over orders through commerce/till.ts and nothing else; no other module depends on commerce.',
      severity: 'error',
      from: { path: '^apps/api/src', pathNot: '^apps/api/src/(commerce/|app\\.ts$|openapi/)' },
      to: { path: '^apps/api/src/commerce', pathNot: '^apps/api/src/commerce/till\\.ts$' },
    },
    {
      name: 'only-the-till-uses-commerce',
      severity: 'error',
      from: { path: '^apps/api/src', pathNot: '^apps/api/src/(commerce/|pos/|app\\.ts$|openapi/)' },
      to: { path: '^apps/api/src/commerce' },
    },
    {
      name: 'commerce-writes-no-ledger',
      comment:
        'Commerce never moves stock or posts journals itself: invoicing, stock and books happen in the POS sale that hands the order over (ADR-039).',
      severity: 'error',
      from: { path: '^apps/api/src/commerce' },
      to: {
        path: '^apps/api/src/(pos|inventory|livestock|finance|procurement|services|ai|assistants|customer-app|platform)',
      },
    },
    {
      name: 'only-the-till-uses-services',
      severity: 'error',
      from: { path: '^apps/api/src', pathNot: '^apps/api/src/(services/|pos/|app\\.ts$|openapi/)' },
      to: { path: '^apps/api/src/services' },
    },
    {
      name: 'iot-stands-apart',
      comment:
        'Device sensing (ADR-041) reads tanks and water knowledge only through SQL functions and writes nothing but its own tables; it never controls equipment from another module, and no module depends on it.',
      severity: 'error',
      from: { path: '^apps/api/src/iot' },
      to: { path: '^apps/api/src/', pathNot: '^apps/api/src/(iot/|common/|config\\.ts$)' },
    },
    {
      name: 'nothing-depends-on-iot',
      severity: 'error',
      from: { path: '^apps/api/src', pathNot: '^apps/api/src/(iot/|app\\.ts$|openapi/)' },
      to: { path: '^apps/api/src/iot' },
    },
    {
      name: 'device-gateway-stays-thin',
      comment: 'The gateway uses only shared packages: validation in contracts, storage through database functions.',
      severity: 'error',
      from: { path: '^apps/device-gateway' },
      to: { path: '^apps/(api|worker|web-admin|web-storefront|mobile-)' },
    },
    {
      name: 'procurement-does-not-use-crm',
      severity: 'error',
      from: { path: '^apps/api/src/procurement' },
      to: { path: '^apps/api/src/crm' },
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
