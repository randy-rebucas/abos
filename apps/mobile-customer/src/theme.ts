/** Colours and spacing, the same tokens as web-admin's globals.css. */
export const colors = {
  brand50: '#ecfeff',
  brand100: '#cffafe',
  brand500: '#0891b2',
  brand600: '#0e7490',
  brand700: '#155e75',
  ink: '#0f172a',
  inkMuted: '#475569',
  inkFaint: '#94a3b8',
  line: '#e2e8f0',
  surface: '#ffffff',
  canvas: '#f8fafc',
  danger: '#b91c1c',
  dangerSoft: '#fef2f2',
  success: '#047857',
  successSoft: '#ecfdf5',
  warn: '#b45309',
  warnSoft: '#fffbeb',
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;
export const radius = 8;
