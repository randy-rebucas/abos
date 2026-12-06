/**
 * The permission registry. Code checks these keys, never role names (spec §2).
 * `pnpm db:migrate` syncs this list, and the system role templates below, into the database.
 * Later milestones add their own permissions here.
 */
export const PERMISSIONS = {
  'tenant.settings.manage': {
    module: 'tenancy',
    description: 'Change the business name, country, currency and time zone',
  },
  'branches.manage': { module: 'tenancy', description: 'Create and edit branches, and see every branch' },
  'warehouses.manage': { module: 'tenancy', description: 'Create and edit warehouses and stock locations' },
  'members.read': { module: 'access', description: 'See the people in the business and their roles' },
  'members.manage': {
    module: 'access',
    description: 'Invite people, change their roles and branches, and remove them',
  },
  'roles.manage': { module: 'access', description: 'Create and edit custom roles' },
  'audit.read': { module: 'audit', description: 'Read the audit log' },
  'billing.read': { module: 'billing', description: 'See the plan, trial, limits and usage' },
  'catalog.manage': {
    module: 'catalog',
    description: 'Create and edit products, variants, prices, barcodes, images and categories',
  },
  'inventory.read': {
    module: 'inventory',
    description: 'See stock levels, costs, movements, lots, valuation and stock documents',
  },
  'inventory.adjust': {
    module: 'inventory',
    description: 'Post stock adjustments and opening stock, run stock counts and set reorder levels',
  },
  'inventory.transfer': {
    module: 'inventory',
    description: 'Create, dispatch and receive stock transfers between warehouses',
  },
  'procurement.read': {
    module: 'procurement',
    description: 'See suppliers, purchase orders, shipments, receipts, supplier invoices and returns',
  },
  'suppliers.manage': {
    module: 'procurement',
    description: 'Create and edit suppliers and their product prices',
  },
  'procurement.manage': {
    module: 'procurement',
    description: 'Draft and send purchase orders, record shipments and supplier invoices',
  },
  'procurement.approve': { module: 'procurement', description: 'Approve purchase orders' },
  'procurement.receive': {
    module: 'procurement',
    description: 'Receive goods into stock and return goods to suppliers',
  },
  'pos.read': {
    module: 'pos',
    description: 'See sales, returns, cash sessions and readings for the branches they can see',
  },
  'pos.sell': {
    module: 'pos',
    description: 'Open and close cash sessions, record pay-ins and pay-outs, and make sales',
  },
  'pos.discount': { module: 'pos', description: 'Give manual discounts at the POS' },
  'pos.void': { module: 'pos', description: 'Void a sale while its cash session is open' },
  'pos.refund': { module: 'pos', description: 'Take returns and give refunds' },
  'pos.z_reading': { module: 'pos', description: 'Post the end-of-day Z reading for a terminal' },
  'pos.reconcile': {
    module: 'pos',
    description: 'Resolve offline-sale exceptions: stock shortfalls, late sales and price differences',
  },
  'pos.manage': {
    module: 'pos',
    description: 'Set up terminals, tax and receipt settings, payment methods and promotions',
  },
  'customers.read': {
    module: 'crm',
    description: 'See customers, their purchases, loyalty points, account balances and statements',
  },
  'customers.manage': {
    module: 'crm',
    description: 'Add and edit customers, their addresses and contact preferences, and import customers',
  },
  'customers.credit': {
    module: 'crm',
    description: 'Set credit limits, payment terms and holds, adjust account balances and void collections',
  },
  'customers.collect': { module: 'crm', description: 'Record customer payments against their accounts' },
  'loyalty.manage': { module: 'crm', description: "Set the loyalty rules and adjust a customer's points" },
  'customer_app.manage': {
    module: 'crm',
    description: "Show and change the shop's customer app link code, and end customers' links",
  },
  'customer_aquariums.read': {
    module: 'crm',
    description:
      'See linked customer app users and the aquariums they share with the shop (each view is logged)',
  },
  'services.read': {
    module: 'services',
    description: 'See service requests, quotations, jobs, reports, bills and contracts',
  },
  'services.manage': {
    module: 'services',
    description:
      'Manage client aquariums, requests, quotations, scheduling and technicians, service bills, contracts and sync issues',
  },
  'services.perform': {
    module: 'services',
    description: 'Carry out assigned service jobs: record work, readings, photos and materials used',
  },
  'orders.read': {
    module: 'commerce',
    description: "See online orders and their buyers' contact and delivery details",
  },
  'orders.manage': {
    module: 'commerce',
    description: 'Prepare, cancel and refund online orders, and record delivery',
  },
  'storefront.manage': {
    module: 'commerce',
    description:
      'Run the online storefront: what is published, branches, delivery zones and fees, and the PayMongo account',
  },
  'wholesale_buyers.manage': {
    module: 'commerce',
    description: 'Invite people to order online for a wholesale customer, and remove them',
  },
  'price_lists.manage': {
    module: 'crm',
    description: 'Create and edit wholesale price lists and assign them to customers',
  },
  'finance.read': {
    module: 'finance',
    description: 'See the chart of accounts, journals, ledgers, trial balance, expenses and payables',
  },
  'accounts.manage': {
    module: 'finance',
    description: 'Edit the chart of accounts, expense categories and finance settings',
  },
  'journals.post': { module: 'finance', description: 'Post and reverse manual journal entries' },
  'periods.lock': { module: 'finance', description: 'Lock accounting months and reopen them' },
  'expenses.manage': { module: 'finance', description: 'Record, pay and void expenses and attach receipts' },
  'payables.pay': { module: 'finance', description: 'Record and void payments to suppliers' },
  'livestock.read': {
    module: 'livestock',
    description:
      'See species listings, livestock batches, individual animals, movements, mortality and livestock value',
  },
  'livestock.manage': {
    module: 'livestock',
    description: 'Create and edit species listings, individual animal records and the quarantine policy',
  },
  'livestock.adjust': {
    module: 'livestock',
    description:
      "Record opening livestock, write down a batch's value and void mortality records entered by mistake",
  },
  'livestock.status': {
    module: 'livestock',
    description: 'Move batches between quarantine, saleable, on hold and sick',
  },
  'livestock.quarantine.release_early': {
    module: 'livestock',
    description: 'Release a batch from quarantine before its quarantine period ends (with a reason)',
  },
  'livestock.mortality.record': { module: 'livestock', description: 'Record animals that died' },
  'livestock.transfer': { module: 'livestock', description: 'Move animals between tanks' },
  'tanks.read': { module: 'tanks', description: 'See tanks and the livestock in them' },
  'tanks.manage': {
    module: 'tanks',
    description: 'Create, edit and retire tanks, set their water profile and ranges, and plan maintenance',
  },
  'tanks.maintain': { module: 'tanks', description: 'Record water tests and tank maintenance' },
  'health.read': {
    module: 'health',
    description: 'See health observations, treatments and mortality analysis',
  },
  'health.record': { module: 'health', description: 'Record health observations' },
  'health.treat': {
    module: 'health',
    description: 'Start and close treatments and record doses, including medication taken from stock',
  },
  'breeding.read': {
    module: 'breeding',
    description: 'See breeding pairs, spawns, fry batches, their costs and breeding performance',
  },
  'breeding.manage': {
    module: 'breeding',
    description:
      'Register breeding pairs, set animals aside as broodstock, record spawns, hatching, stages, losses, growth, feeding and moves, and close fry batches',
  },
  'breeding.costs': {
    module: 'breeding',
    description:
      'Add direct costs to fry batches (paid from cash or bank, or allocated from an expense) and void them',
  },
  'breeding.release': {
    module: 'breeding',
    description: 'Release offspring from fry batches into livestock stock',
  },
  'ai.usage.read': {
    module: 'ai',
    description: "See the business's AI credits, usage and the log of AI requests",
  },
  'ai.settings.manage': { module: 'ai', description: 'Turn AI features on or off for the business' },
  'ai.identify': {
    module: 'ai',
    description: 'Identify fish and other livestock from photos (uses AI credits)',
  },
  'ai.assist': {
    module: 'ai',
    description:
      'Ask the care and health assistants (uses AI credits); confirming a health observation they propose also needs health.record',
  },
  'ai.proposals.read': {
    module: 'ai',
    description:
      'See actions AI has proposed; confirming one also needs the permission for that action, such as drafting a purchase order',
  },
  'knowledge.documents.read': {
    module: 'knowledge',
    description: "Read the business's knowledge documents and search the knowledge base",
  },
  'knowledge.documents.manage': {
    module: 'knowledge',
    description: 'Add, edit and archive knowledge documents such as care sheets and policies',
  },
  'iot.read': { module: 'iot', description: 'See aquarium devices, their sensor readings and alerts' },
  'iot.manage': {
    module: 'iot',
    description:
      'Register devices, issue and revoke their credentials, place them on tanks, and set sensor limits and alert settings',
  },
  'iot.calibrate': { module: 'iot', description: 'Record sensor calibrations' },
  'iot.command.send': {
    module: 'iot',
    description:
      'Switch lights and pumps, run feeders and change their schedules, within each output’s safety limits',
  },
  'iot.alerts.manage': {
    module: 'iot',
    description: 'Acknowledge and resolve device alerts with the action taken; receives alert emails',
  },
} as const satisfies Record<string, { module: string; description: string }>;

export type Permission = keyof typeof PERMISSIONS;
export const PERMISSION_KEYS = Object.keys(PERMISSIONS) as Permission[];

export function isPermission(value: string): value is Permission {
  return Object.hasOwn(PERMISSIONS, value);
}

/**
 * Roles every tenant starts with (spec §2). They are read-only in a tenant; a business that needs
 * something different creates a custom role. The tenant owner is a membership flag with every
 * permission, not a role.
 */
export const SYSTEM_ROLES = {
  admin: {
    name: 'Business administrator',
    description: 'Runs the business settings, people and roles',
    permissions: [
      'ai.usage.read',
      'ai.settings.manage',
      'ai.identify',
      'ai.assist',
      'ai.proposals.read',
      'knowledge.documents.read',
      'knowledge.documents.manage',
      'tenant.settings.manage',
      'branches.manage',
      'warehouses.manage',
      'members.read',
      'members.manage',
      'roles.manage',
      'audit.read',
      'billing.read',
      'catalog.manage',
      'inventory.read',
      'inventory.adjust',
      'inventory.transfer',
      'procurement.read',
      'suppliers.manage',
      'procurement.manage',
      'procurement.approve',
      'procurement.receive',
      'pos.read',
      'pos.sell',
      'pos.discount',
      'pos.void',
      'pos.refund',
      'pos.z_reading',
      'pos.reconcile',
      'pos.manage',
      'customers.read',
      'customers.manage',
      'customers.credit',
      'customers.collect',
      'loyalty.manage',
      'price_lists.manage',
      'customer_app.manage',
      'customer_aquariums.read',
      'services.read',
      'services.manage',
      'services.perform',
      'orders.read',
      'orders.manage',
      'storefront.manage',
      'wholesale_buyers.manage',
      'finance.read',
      'accounts.manage',
      'journals.post',
      'periods.lock',
      'expenses.manage',
      'payables.pay',
      'livestock.read',
      'livestock.manage',
      'livestock.adjust',
      'livestock.status',
      'livestock.quarantine.release_early',
      'livestock.mortality.record',
      'livestock.transfer',
      'tanks.read',
      'tanks.manage',
      'tanks.maintain',
      'health.read',
      'health.record',
      'health.treat',
      'breeding.read',
      'breeding.manage',
      'breeding.costs',
      'breeding.release',
      'iot.read',
      'iot.manage',
      'iot.calibrate',
      'iot.command.send',
      'iot.alerts.manage',
    ],
  },
  branch_manager: {
    name: 'Branch manager',
    description: 'Runs one or more branches',
    permissions: [
      'ai.identify',
      'ai.assist',
      'members.read',
      'inventory.read',
      'inventory.adjust',
      'inventory.transfer',
      'procurement.read',
      'procurement.approve',
      'procurement.receive',
      'pos.read',
      'pos.sell',
      'pos.discount',
      'pos.void',
      'pos.refund',
      'pos.z_reading',
      'pos.reconcile',
      'customers.read',
      'customers.manage',
      'customers.collect',
      'customer_aquariums.read',
      'services.read',
      'services.manage',
      'services.perform',
      'orders.read',
      'orders.manage',
      'expenses.manage',
      'livestock.read',
      'livestock.status',
      'livestock.quarantine.release_early',
      'livestock.mortality.record',
      'livestock.transfer',
      'tanks.read',
      'tanks.maintain',
      'health.read',
      'health.record',
      'breeding.read',
      'iot.read',
      'iot.calibrate',
      'iot.command.send',
      'iot.alerts.manage',
    ],
  },
  cashier: { name: 'Cashier', description: 'Sells at the POS', permissions: ['pos.sell'] },
  inventory_manager: {
    name: 'Inventory manager',
    description: 'Looks after stock, transfers and receiving',
    permissions: [
      'warehouses.manage',
      'catalog.manage',
      'inventory.read',
      'inventory.adjust',
      'inventory.transfer',
      'procurement.read',
      'suppliers.manage',
      'procurement.manage',
      'procurement.receive',
      'livestock.read',
      'livestock.adjust',
      'tanks.read',
      'ai.proposals.read',
    ],
  },
  livestock_specialist: {
    name: 'Livestock specialist',
    description: 'Looks after livestock, tanks and health records',
    permissions: [
      'ai.identify',
      'ai.assist',
      'inventory.read',
      'livestock.read',
      'livestock.manage',
      'livestock.adjust',
      'livestock.status',
      'livestock.quarantine.release_early',
      'livestock.mortality.record',
      'livestock.transfer',
      'tanks.read',
      'tanks.manage',
      'tanks.maintain',
      'health.read',
      'health.record',
      'health.treat',
      'breeding.read',
      'knowledge.documents.read',
      'knowledge.documents.manage',
      'iot.read',
      'iot.calibrate',
      'iot.command.send',
      'iot.alerts.manage',
    ],
  },
  technician: {
    name: 'Aquatic technician',
    description: 'Carries out aquarium services',
    permissions: [
      'ai.identify',
      'ai.assist',
      'tanks.read',
      'livestock.read',
      'livestock.transfer',
      'tanks.maintain',
      'health.read',
      'health.record',
      'knowledge.documents.read',
      'customer_aquariums.read',
      'services.read',
      'services.perform',
      'iot.read',
      'iot.calibrate',
      'iot.command.send',
    ],
  },
  breeder: {
    name: 'Breeder',
    description: 'Manages breeding pairs and fry',
    permissions: [
      'ai.identify',
      'ai.assist',
      'inventory.read',
      'livestock.read',
      'livestock.status',
      'livestock.mortality.record',
      'livestock.transfer',
      'tanks.read',
      'tanks.maintain',
      'health.read',
      'health.record',
      'health.treat',
      'breeding.read',
      'breeding.manage',
      'breeding.release',
      'knowledge.documents.read',
      'iot.read',
    ],
  },
  accountant: {
    name: 'Accountant',
    description: 'Keeps the books: journals, expenses, payables and the month lock',
    permissions: [
      'audit.read',
      'billing.read',
      'inventory.read',
      'procurement.read',
      'pos.read',
      'customers.read',
      'customers.collect',
      'finance.read',
      'accounts.manage',
      'journals.post',
      'periods.lock',
      'expenses.manage',
      'payables.pay',
      'livestock.read',
      'breeding.read',
      'breeding.costs',
      'ai.usage.read',
    ],
  },
} as const satisfies Record<
  string,
  { name: string; description: string; permissions: readonly Permission[] }
>;

export type SystemRoleKey = keyof typeof SYSTEM_ROLES;
