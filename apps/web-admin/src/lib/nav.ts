import type { Feature, Permission } from '@abos/contracts';
import {
  BarChart3,
  BookOpen,
  CreditCard,
  Bot,
  Building2,
  Cpu,
  Egg,
  Fish,
  Gift,
  Globe,
  HeartPulse,
  LayoutDashboard,
  type LucideIcon,
  Package,
  Printer,
  ScanSearch,
  ReceiptText,
  ScrollText,
  Smartphone,
  Settings,
  ShoppingCart,
  Sparkles,
  Store,
  Truck,
  Upload,
  Users,
  Warehouse,
  Waves,
  Wrench,
  Wallet,
} from 'lucide-react';

/** Sidebar sections, in display order. */
export const NAV_GROUPS = ['Overview', 'Sales', 'Stock', 'Aquatics', 'Finance', 'AI', 'Business'] as const;
export type NavGroup = (typeof NAV_GROUPS)[number];

export interface NavItem {
  label: string;
  /** The sidebar section the item is listed under. */
  group: NavGroup;
  href: string;
  icon: LucideIcon;
  /** Set while the module is not built yet: the milestone that delivers it (docs/architecture/roadmap.md). */
  milestone?: number;
  summary?: string;
  /** Hidden when the tenant's plan lacks this feature (ADR-019). */
  feature?: Feature;
  /** Hidden unless the member has at least one of these permissions. */
  anyPermission?: Permission[];
}

/** The business web app's primary navigation (spec §11). */
export const NAV: NavItem[] = [
  { label: 'Dashboard', group: 'Overview', href: '/dashboard', icon: LayoutDashboard },
  {
    label: 'POS',
    group: 'Sales',
    href: '/pos',
    icon: ShoppingCart,
    feature: 'pos',
    summary:
      'Retail and wholesale sales, payments, refunds, cash sessions, BIR invoices and offline selling.',
  },
  {
    label: 'Products',
    group: 'Stock',
    href: '/products',
    icon: Package,
    feature: 'inventory',
    summary: 'Product catalog with variants, barcodes, images and prices.',
  },
  {
    label: 'Inventory',
    group: 'Stock',
    href: '/inventory',
    icon: Warehouse,
    feature: 'inventory',
    summary: 'Stock ledger, transfers, adjustments, reorder levels and expiry tracking.',
  },
  {
    label: 'Livestock',
    group: 'Aquatics',
    href: '/livestock',
    icon: Fish,
    feature: 'livestock.basic',
    anyPermission: ['livestock.read', 'livestock.manage', 'accounts.manage'],
    summary: 'Livestock batches, quarantine, mortality, tank moves, write-downs and livestock costing.',
  },
  {
    label: 'Aquariums',
    group: 'Aquatics',
    href: '/tanks',
    icon: Waves,
    feature: 'tanks',
    anyPermission: ['tanks.read', 'tanks.manage'],
    summary: 'Tanks, water tests and safe ranges, and maintenance schedules.',
  },
  {
    label: 'Care',
    group: 'Aquatics',
    href: '/care',
    icon: HeartPulse,
    feature: 'health',
    anyPermission: [
      'health.read',
      'health.record',
      'health.treat',
      'tanks.read',
      'tanks.manage',
      'tanks.maintain',
    ],
    summary: 'Water out of range, maintenance due, health observations, treatments and mortality analysis.',
  },
  {
    label: 'Breeding',
    group: 'Aquatics',
    href: '/breeding',
    icon: Egg,
    feature: 'breeding',
    anyPermission: ['breeding.read', 'breeding.manage', 'breeding.costs', 'breeding.release'],
    summary: 'Breeding pairs, spawns, fry batches, their costs and release to stock.',
  },
  {
    label: 'Customers',
    group: 'Sales',
    href: '/customers',
    icon: Users,
    feature: 'crm',
    summary: 'Customer profiles, purchase history, loyalty, credit accounts and wholesale price lists.',
  },
  {
    label: 'Suppliers',
    group: 'Stock',
    href: '/suppliers',
    icon: Truck,
    feature: 'procurement',
    summary: 'Supplier directory, catalogs and performance.',
  },
  {
    label: 'Procurement',
    group: 'Stock',
    href: '/procurement',
    icon: ScrollText,
    feature: 'procurement',
    summary: 'Purchase orders, shipments and receiving with inspection.',
  },
  {
    label: 'Orders',
    group: 'Sales',
    href: '/orders',
    icon: Store,
    feature: 'ecommerce',
    anyPermission: ['orders.read', 'orders.manage'],
    summary: 'Online store orders: payment, pickup, delivery and tracking.',
  },
  {
    label: 'Services',
    group: 'Sales',
    href: '/services',
    icon: Wrench,
    feature: 'services',
    anyPermission: ['services.read', 'services.manage', 'services.perform'],
    summary: 'Service requests, quotations, maintenance contracts and technician reports.',
  },
  {
    label: 'Finance',
    group: 'Finance',
    href: '/finance',
    icon: Wallet,
    feature: 'finance',
    anyPermission: [
      'finance.read',
      'accounts.manage',
      'journals.post',
      'periods.lock',
      'expenses.manage',
      'payables.pay',
    ],
    summary: 'Journals, chart of accounts, trial balance, expenses and supplier payables.',
  },
  {
    label: 'Reports',
    group: 'Finance',
    // The finance reports (Milestone 5c) under the Finance module; this entry also opens them to
    // members with pos.read only, who see the sales summary there.
    href: '/finance/reports',
    icon: BarChart3,
    feature: 'reports.basic',
    anyPermission: ['finance.read', 'pos.read'],
    summary: 'Profit and loss, balance sheet, cash flow, branch profitability, sales and VAT reports.',
  },
  {
    label: 'Knowledge',
    group: 'AI',
    href: '/knowledge',
    icon: BookOpen,
    feature: 'ai.documents',
    anyPermission: ['knowledge.documents.read', 'knowledge.documents.manage'],
    summary: 'Your procedures, policies and care sheets, searched together with ABOS species knowledge.',
  },
  {
    label: 'AI proposals',
    group: 'AI',
    href: '/ai/proposals',
    icon: Sparkles,
    anyPermission: ['ai.proposals.read'],
    summary: 'Actions AI suggested, waiting for a person to confirm or reject.',
  },
  {
    label: 'Identify fish',
    group: 'AI',
    href: '/ai/identify',
    icon: ScanSearch,
    feature: 'ai.identification',
    anyPermission: ['ai.identify'],
    summary: 'Likely species from photos, with published care facts and their sources.',
  },
  {
    label: 'AI Assistant',
    group: 'AI',
    href: '/ai/assistant',
    icon: Bot,
    feature: 'ai.assistants',
    anyPermission: ['ai.assist'],
    summary:
      'Care and health questions, aquarium plans from your catalog, and business questions, with sources.',
  },
  {
    label: 'Devices',
    group: 'Aquatics',
    href: '/devices',
    icon: Cpu,
    feature: 'iot',
    anyPermission: ['iot.read', 'iot.manage', 'iot.calibrate', 'iot.alerts.manage'],
    summary: 'Aquarium sensors, readings and alerts.',
  },
  { label: 'Settings', group: 'Business', href: '/settings/business', icon: Settings },
];

export const SETTINGS_NAV: {
  label: string;
  href: string;
  icon: LucideIcon;
  permission?: Permission;
  /** Shown when the member has at least one of these permissions. */
  anyPermission?: Permission[];
  /** Hidden when the tenant's plan lacks this feature. */
  feature?: Feature;
}[] = [
  { label: 'Business', href: '/settings/business', icon: Building2 },
  { label: 'Branches', href: '/settings/branches', icon: Store },
  { label: 'Warehouses', href: '/settings/warehouses', icon: Warehouse },
  { label: 'Members', href: '/settings/members', icon: Users },
  { label: 'Roles', href: '/settings/roles', icon: ScrollText },
  { label: 'POS (tax and receipts)', href: '/settings/pos', icon: Printer, feature: 'pos' },
  {
    label: 'Loyalty',
    href: '/settings/loyalty',
    icon: Gift,
    permission: 'customers.read',
    feature: 'crm',
  },
  {
    label: 'Finance',
    href: '/settings/finance',
    icon: Wallet,
    anyPermission: ['finance.read', 'accounts.manage', 'periods.lock'],
    feature: 'finance',
  },
  {
    label: 'Customer app',
    href: '/settings/customer-app',
    icon: Smartphone,
    anyPermission: ['customer_aquariums.read', 'customer_app.manage'],
    feature: 'customer_aquariums',
  },
  {
    label: 'Online store',
    href: '/settings/storefront',
    icon: Globe,
    anyPermission: ['storefront.manage', 'orders.read', 'orders.manage'],
    feature: 'ecommerce',
  },
  { label: 'Import', href: '/settings/import', icon: Upload },
  { label: 'AI', href: '/settings/ai', icon: Bot },
  { label: 'Audit log', href: '/settings/audit', icon: ReceiptText },
  { label: 'Plan and usage', href: '/settings/plan', icon: CreditCard, permission: 'billing.read' },
];
