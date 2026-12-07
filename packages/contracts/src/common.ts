import { z } from 'zod';

export const uuid = z.uuid();
export const isoDateTime = z.iso.datetime({ offset: true });

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

/** At least 12 characters (NIST SP 800-63B); no composition rules. */
export const password = z.string().min(12, 'Use at least 12 characters').max(128);

export const personName = z.string().trim().min(1).max(120);

/** Paths of the storefront site that a business slug (its store address, /{slug}) may not take. */
export const RESERVED_SLUGS: readonly string[] = [
  'sign-in',
  'sign-up',
  'invite',
  'app-return',
  'api',
  // Static files in apps/web-storefront/public.
  'catalog',
];

/** Lowercase letters, digits and single hyphens, 3–48 characters. */
export const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,47}$/, 'Use 3–48 lowercase letters, digits or hyphens')
  .refine((s) => !RESERVED_SLUGS.includes(s), 'This address is reserved; choose another');

/** Short codes for branches and warehouses, such as MAIN or QC-01. */
export const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, 'Use up to 20 letters, digits or hyphens');

export const countryCode = z.string().trim().toUpperCase().length(2);
export const currencyCode = z.string().trim().toUpperCase().length(3);

export const timeZone = z.string().refine((tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'Unknown time zone');

export const cursorQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });
