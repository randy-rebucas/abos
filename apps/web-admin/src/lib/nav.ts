import {
  BarChart3,
  Bot,
  Building2,
  Cpu,
  Egg,
  Fish,
  HeartPulse,
  LayoutDashboard,
  type LucideIcon,
  Package,
  ReceiptText,
  ScrollText,
  Settings,
  ShoppingCart,
  Store,
  Truck,
  Users,
  Warehouse,
  Waves,
  Wrench,
  Wallet,
} from 'lucide-react';

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Set while the module is not built yet: the milestone that delivers it (docs/architecture/roadmap.md). */
  milestone?: number;
  summary?: string;
}

/** The business web app's primary navigation (spec §11). */
export const NAV: NavItem[] = [
  { label: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
  {
    label: 'POS',
    href: '/m/pos',
    icon: ShoppingCart,
    milestone: 4,
    summary:
      'Retail and wholesale sales, payments, refunds, cash sessions, BIR invoices and offline selling.',
  },
  {
    label: 'Products',
    href: '/m/products',
    icon: Package,
    milestone: 2,
    summary: 'Product catalog with variants, barcodes, images and prices.',
  },
  {
    label: 'Inventory',
    href: '/m/inventory',
    icon: Warehouse,
    milestone: 3,
    summary: 'Stock ledger, transfers, adjustments, reorder levels and expiry tracking.',
  },
  {
    label: 'Livestock',
    href: '/m/livestock',
    icon: Fish,
    milestone: 6,
    summary: 'Livestock batches, quarantine, mortality and livestock costing.',
  },
  {
    label: 'Aquariums',
    href: '/m/aquariums',
    icon: Waves,
    milestone: 7,
    summary: 'Tanks, water readings, species-aware thresholds and maintenance.',
  },
  {
    label: 'Fish Health',
    href: '/m/fish-health',
    icon: HeartPulse,
    milestone: 7,
    summary: 'Health records, treatments and quarantine history.',
  },
  {
    label: 'Breeding',
    href: '/m/breeding',
    icon: Egg,
    milestone: 7,
    summary: 'Breeding pairs, spawns, fry batches and release to stock.',
  },
  {
    label: 'Customers',
    href: '/m/customers',
    icon: Users,
    milestone: 5,
    summary: 'Customer profiles, purchase history and loyalty.',
  },
  {
    label: 'Suppliers',
    href: '/m/suppliers',
    icon: Truck,
    milestone: 3,
    summary: 'Supplier directory, catalogs and performance.',
  },
  {
    label: 'Procurement',
    href: '/m/procurement',
    icon: ScrollText,
    milestone: 3,
    summary: 'Purchase orders, shipments and receiving with inspection.',
  },
  {
    label: 'Orders',
    href: '/m/orders',
    icon: Store,
    milestone: 11,
    summary: 'Online and wholesale orders, delivery and pickup.',
  },
  {
    label: 'Services',
    href: '/m/services',
    icon: Wrench,
    milestone: 11,
    summary: 'Service requests, quotations, maintenance contracts and technician reports.',
  },
  {
    label: 'Finance',
    href: '/m/finance',
    icon: Wallet,
    milestone: 5,
    summary: 'Journal, receivables, payables, expenses and profit and loss.',
  },
  {
    label: 'Reports',
    href: '/m/reports',
    icon: BarChart3,
    milestone: 5,
    summary: 'Sales, profit, stock and mortality reports.',
  },
  {
    label: 'AI Assistant',
    href: '/m/ai',
    icon: Bot,
    milestone: 9,
    summary: 'Care, health, compatibility and business questions, with sources.',
  },
  {
    label: 'Devices',
    href: '/m/devices',
    icon: Cpu,
    milestone: 12,
    summary: 'Aquarium sensors, alerts and equipment control.',
  },
  { label: 'Settings', href: '/settings/business', icon: Settings },
];

export const SETTINGS_NAV = [
  { label: 'Business', href: '/settings/business', icon: Building2 },
  { label: 'Branches', href: '/settings/branches', icon: Store },
  { label: 'Warehouses', href: '/settings/warehouses', icon: Warehouse },
  { label: 'Members', href: '/settings/members', icon: Users },
  { label: 'Roles', href: '/settings/roles', icon: ScrollText },
  { label: 'Audit log', href: '/settings/audit', icon: ReceiptText },
];
