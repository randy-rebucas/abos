/**
 * What a plan can include (spec §6, §14). Features switch a module on or off; limits cap how many
 * of something a tenant may have. The API checks both on the server (ADR-019); clients only hide
 * what the plan lacks. `pnpm db:migrate` syncs these keys into `entitlement_keys`.
 */
export const FEATURES = {
  pos: { name: 'POS', description: 'Point of sale, payments and cash sessions' },
  inventory: { name: 'Product inventory', description: 'Product catalog, stock and transfers' },
  'livestock.basic': { name: 'Livestock', description: 'Livestock batches, quarantine and mortality' },
  crm: { name: 'Customer records', description: 'Customer profiles and purchase history' },
  finance: { name: 'Accounting', description: 'Chart of accounts, journals, expenses and payables' },
  'reports.basic': { name: 'Basic reports', description: 'Sales, stock and mortality reports' },
  tanks: { name: 'Tank management', description: 'Tanks, water readings and maintenance' },
  health: { name: 'Health records', description: 'Fish health records and treatments' },
  procurement: { name: 'Procurement', description: 'Suppliers, purchase orders and receiving' },
  'reports.advanced': { name: 'Advanced reports', description: 'Profitability and trend reports' },
  'ai.identification': { name: 'AI fish identification', description: 'Identify fish from photos' },
  customer_aquariums: {
    name: 'Customer aquarium profiles',
    description: "Customers' aquariums, shared with the shop",
  },
  wholesale: { name: 'Wholesale', description: 'Wholesale price lists and orders' },
  services: {
    name: 'Aquarium services',
    description: 'Service requests, quotations, technician jobs, service reports and maintenance contracts',
  },
  breeding: { name: 'Breeding', description: 'Breeding pairs, spawns and fry batches' },
  'analytics.advanced': { name: 'Advanced analytics', description: 'Analytics across branches' },
  'ai.business_assistant': {
    name: 'AI business assistant',
    description: 'Questions about sales, stock and costs',
  },
  ecommerce: { name: 'E-commerce', description: 'Online storefront and orders' },
  api_access: { name: 'API integrations', description: 'API keys for outside systems' },
  'access.custom_roles': { name: 'Custom permissions', description: 'Create custom roles' },
  'ai.assistants': {
    name: 'AI care and health assistants',
    description: 'Ask care and health questions, answered from published knowledge with sources',
  },
  'ai.documents': {
    name: 'AI knowledge documents',
    description: 'Your own care sheets and policies, searchable and used by AI answers',
  },
  iot: {
    name: 'Aquarium devices',
    description: 'Sensors on tanks: readings, calibration, charts and confirmed alerts',
  },
} as const satisfies Record<string, { name: string; description: string }>;

export type Feature = keyof typeof FEATURES;
export const FEATURE_KEYS = Object.keys(FEATURES) as Feature[];

/**
 * Countable limits. Usage is the current count, checked by a database trigger in the same
 * transaction as the insert (so two requests at once cannot both take the last place).
 */
export const LIMITS = {
  branches: { name: 'Branches', description: 'Active branches' },
  warehouses: { name: 'Warehouses', description: 'Active warehouses and stock locations' },
  members: { name: 'Users', description: 'Members plus pending invitations' },
  /** A monthly allowance, not a count: usage is the cost of this month's AI requests (ADR-032). */
  ai_credits: {
    name: 'AI credits per month',
    description: 'Credits AI requests may use each calendar month (1 credit = US$0.01 of model cost)',
  },
  devices: { name: 'Devices', description: 'Aquarium devices that are not retired' },
} as const satisfies Record<string, { name: string; description: string }>;

export type Limit = keyof typeof LIMITS;
export const LIMIT_KEYS = Object.keys(LIMITS) as Limit[];

export type EntitlementKey = Feature | Limit;

export function isFeature(key: string): key is Feature {
  return Object.hasOwn(FEATURES, key);
}
export function isLimit(key: string): key is Limit {
  return Object.hasOwn(LIMITS, key);
}

/**
 * Plans ABOS starts with (spec §14; open decision D-10). They are data: the control plane edits
 * them, and the sync only creates a missing plan or adds an entitlement key a plan has never had.
 * Prices are left unset until the owner decides them. `null` limit means unlimited.
 */
export interface DefaultPlan {
  name: string;
  description: string;
  sortOrder: number;
  trialDefault?: boolean;
  features: readonly Feature[];
  limits: Record<Limit, number | null>;
}

const STARTER: readonly Feature[] = [
  'pos',
  'inventory',
  'livestock.basic',
  'crm',
  'finance',
  'reports.basic',
];
const PROFESSIONAL: readonly Feature[] = [
  ...STARTER,
  'tanks',
  'health',
  'procurement',
  'reports.advanced',
  'ai.identification',
  'customer_aquariums',
  'services',
  'ai.documents',
  'ai.assistants',
];
const BUSINESS: readonly Feature[] = [
  ...PROFESSIONAL,
  'wholesale',
  'breeding',
  'analytics.advanced',
  'ai.business_assistant',
  'ecommerce',
  'api_access',
  'iot',
];

export const DEFAULT_PLANS = {
  starter: {
    name: 'Starter',
    description: 'Small aquatic shops',
    sortOrder: 10,
    features: STARTER,
    limits: { branches: 1, warehouses: 2, members: 3, ai_credits: 0, devices: 0 },
  },
  professional: {
    name: 'Professional',
    description: 'Established aquarium shops',
    sortOrder: 20,
    features: PROFESSIONAL,
    limits: { branches: 2, warehouses: 5, members: 10, ai_credits: 2000, devices: 0 },
  },
  business: {
    name: 'Business',
    description: 'Wholesalers, breeders and multi-branch operations',
    sortOrder: 30,
    trialDefault: true,
    features: BUSINESS,
    limits: { branches: 10, warehouses: 30, members: 50, ai_credits: 10000, devices: 25 },
  },
  enterprise: {
    name: 'Enterprise',
    description: 'Large aquatic businesses and chains',
    sortOrder: 40,
    features: [...BUSINESS, 'access.custom_roles'],
    limits: { branches: null, warehouses: null, members: null, ai_credits: 50000, devices: null },
  },
} as const satisfies Record<string, DefaultPlan>;

/** Days of trial a new tenant gets on the trial plan. */
export const DEFAULT_TRIAL_DAYS = 14;

// Platform (control plane) access, separate from tenant permissions (ADR-006) ------------------

export const PLATFORM_PERMISSIONS = {
  'platform.tenants.read': 'See every tenant, its plan and usage',
  'platform.tenants.manage': 'Suspend and reactivate tenants',
  'platform.subscriptions.manage': "Change a tenant's plan, status, period and overrides",
  'platform.plans.manage': 'Create and edit plans and their entitlements',
  'platform.support.access': "Open a tenant's data read-only for a limited time",
  'platform.audit.read': 'Read the platform audit log',
  'platform.knowledge.manage': 'Edit global species knowledge and its sources (drafts)',
  'platform.knowledge.publish': 'Publish species knowledge to every business',
  'platform.ai.manage':
    'Switch AI features and models, see AI usage and evaluations, rebuild the knowledge index',
} as const;

export type PlatformPermission = keyof typeof PLATFORM_PERMISSIONS;

/** Platform staff roles. Granted only from the command line (`pnpm platform:grant`). */
export const PLATFORM_ROLES = {
  platform_admin: {
    name: 'Platform administrator',
    permissions: Object.keys(PLATFORM_PERMISSIONS) as PlatformPermission[],
  },
  support: {
    name: 'Support',
    permissions: ['platform.tenants.read', 'platform.support.access'] as PlatformPermission[],
  },
  billing: {
    name: 'Billing',
    permissions: [
      'platform.tenants.read',
      'platform.subscriptions.manage',
      'platform.audit.read',
    ] as PlatformPermission[],
  },
  knowledge: {
    name: 'Knowledge curator',
    permissions: ['platform.knowledge.manage', 'platform.knowledge.publish'] as PlatformPermission[],
  },
} as const;

export type PlatformRole = keyof typeof PLATFORM_ROLES;
export const PLATFORM_ROLE_KEYS = Object.keys(PLATFORM_ROLES) as PlatformRole[];

/** The longest a support access grant may last. */
export const SUPPORT_ACCESS_MAX_MINUTES = 240;
