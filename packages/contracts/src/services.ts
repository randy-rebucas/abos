import { z } from 'zod';
import { minorAmount } from './billing.js';
import {
  maintenanceTask,
  readingEvaluation,
  testMethod,
  validParameterValue,
  waterParameter,
} from './care.js';
import { cursorQuery, isoDateTime, uuid } from './common.js';
import { isoDate, quantity } from './inventory.js';
import { waterType } from './knowledge.js';
import { lineValue } from './pos-pricing.js';

/**
 * Aquarium services (spec §3.9; Milestone 11a, ADR-038): request → quotation → approval → job with
 * technicians → work record with readings, photos and materials → service report → a bill charged
 * at the till. Recurring contracts create jobs and bills on a schedule. Technicians record work in
 * the staff app, offline if need be, and sync it with client UUIDs.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().default(null);
const ref = z.object({ id: uuid, number: z.string() });
const named = z.object({ id: uuid, name: z.string() });
const customerRef = z.object({ id: uuid, code: z.string(), name: z.string() });

type NoDefaults<S extends z.ZodRawShape> = {
  [K in keyof S]: S[K] extends z.ZodDefault<infer I extends z.ZodType> ? I : S[K];
};
/**
 * The fields without their defaults, for PATCH schemas: zod 4 applies a default inside
 * `.partial()`, which would reset every field the request leaves out.
 */
function withoutDefaults<S extends z.ZodRawShape>(o: z.ZodObject<S>): z.ZodObject<NoDefaults<S>> {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(o.shape))
    shape[k] = v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType);
  return z.object(shape) as unknown as z.ZodObject<NoDefaults<S>>;
}

export const SERVICE_PHOTOS_MAX = 12;
/** Days ahead the worker creates contract visits. */
export const CONTRACT_HORIZON_DAYS = 14;
/** Days of assigned jobs the staff app keeps for offline work. */
export const TECHNICIAN_PACK_DAYS = 7;
export const SYNC_BATCH_MAX = 20;
export const BILL_LINES_MAX = 100;

export const SERVICE_KINDS = {
  installation: 'Aquarium installation',
  tank_cleaning: 'Tank cleaning',
  water_change: 'Water change',
  equipment_installation: 'Equipment installation',
  equipment_repair: 'Equipment repair',
  aquascaping: 'Aquascaping',
  relocation: 'Aquarium relocation',
  maintenance: 'Maintenance visit',
  other: 'Other service',
} as const;
export type ServiceKind = keyof typeof SERVICE_KINDS;
export const serviceKind = z.enum(Object.keys(SERVICE_KINDS) as [ServiceKind, ...ServiceKind[]]);

const labels = <T extends Record<string, string>>(o: T) =>
  z.enum(Object.keys(o) as [keyof T & string, ...(keyof T & string)[]]);

export const REQUEST_STATUSES = {
  open: 'New',
  quoted: 'Quotation sent',
  approved: 'Approved',
  scheduled: 'Scheduled',
  completed: 'Completed',
  declined: 'Declined',
  cancelled: 'Cancelled',
} as const;
export const requestStatus = labels(REQUEST_STATUSES);
export type RequestStatus = z.infer<typeof requestStatus>;

export const QUOTATION_STATUSES = {
  draft: 'Draft',
  sent: 'Waiting for the customer',
  approved: 'Approved',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
  expired: 'Expired',
} as const;
export const quotationStatus = labels(QUOTATION_STATUSES);
export type QuotationStatus = z.infer<typeof quotationStatus>;

export const APPROVAL_METHODS = {
  in_app: 'In the customer app',
  in_person: 'In person',
  phone: 'By phone',
  written: 'In writing',
} as const;
export const approvalMethod = labels(APPROVAL_METHODS);

export const JOB_STATUSES = {
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
} as const;
export const jobStatus = labels(JOB_STATUSES);
export type JobStatus = z.infer<typeof jobStatus>;

/** Where a job's bill comes from. Billable materials are added to any of them. */
export const JOB_BILLING = {
  quotation: 'The approved quotation',
  contract: 'The service contract',
  materials: 'Materials only',
} as const;
export const jobBilling = labels(JOB_BILLING);

export const PHOTO_KINDS = { before: 'Before', after: 'After', other: 'Other' } as const;
export const servicePhotoKind = labels(PHOTO_KINDS);

export const BILL_STATUSES = {
  open: 'Waiting at the till',
  charged: 'Charged',
  cancelled: 'Cancelled',
} as const;
export const billStatus = labels(BILL_STATUSES);

export const CONTRACT_STATUSES = { active: 'Active', paused: 'Paused', ended: 'Ended' } as const;
export const contractStatus = labels(CONTRACT_STATUSES);

export const CONTRACT_BILLING = {
  per_visit: 'Billed after each visit',
  monthly: 'Fixed monthly fee',
} as const;
export const contractBilling = labels(CONTRACT_BILLING);

export const SYNC_ISSUE_KINDS = {
  job_changed: 'The job changed while the technician was offline',
  stock_shortfall: 'Materials the stock location could not cover',
} as const;
export const syncIssueKind = labels(SYNC_ISSUE_KINDS);

export const MATERIAL_STATUSES = {
  posted: 'Taken from stock',
  shortfall: 'Waiting: not enough stock',
  written_off: 'Not taken from stock',
} as const;
export const materialStatus = labels(MATERIAL_STATUSES);

/** Quantity in thousandths, as stock and the till count it. */
export const toMilli = (q: number) => Math.round(q * 1000);

/** Pure: the amount of a line and the total of a quotation or bill (prices include VAT). */
export function serviceLineAmount(quantity: number, unitPrice: number): number {
  return lineValue(toMilli(quantity), unitPrice);
}
export function serviceTotal(lines: readonly { quantity: number; unitPrice: number }[]): number {
  return lines.reduce((s, l) => s + serviceLineAmount(l.quantity, l.unitPrice), 0);
}

/** Pure: a sent quotation past its valid-until date (a business date) shows as expired. */
export function effectiveQuotationStatus(
  status: Exclude<QuotationStatus, 'expired'>,
  validUntil: string,
  today: string,
): QuotationStatus {
  return status === 'sent' && validUntil < today ? 'expired' : status;
}

// Service aquariums ----------------------------------------------------------------------------

export const serviceAquariumFields = z.object({
  customerId: uuid,
  addressId: uuid.nullable().default(null),
  name: text(80),
  waterType,
  volumeLiters: z.number().positive().max(1_000_000).nullable().default(null),
  /** A published water profile (ADR-030) for reference ranges; without one there are none. */
  profileId: uuid.nullable().default(null),
  /** The customer's own app aquarium, when they have shared it with the shop (ADR-036). */
  sharedAquariumId: uuid.nullable().default(null),
  notes: optText(1000),
});
export const createServiceAquariumRequest = serviceAquariumFields;
export const updateServiceAquariumRequest = withoutDefaults(serviceAquariumFields)
  .omit({ customerId: true })
  .partial()
  .extend({ status: z.enum(['active', 'retired']).optional() })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const serviceAquarium = z.object({
  id: uuid,
  customer: customerRef,
  address: z.object({ id: uuid, label: z.string().nullable(), text: z.string() }).nullable(),
  name: z.string(),
  waterType,
  volumeLiters: z.number().nullable(),
  profile: named.nullable(),
  shared: named.nullable(),
  notes: z.string().nullable(),
  status: z.enum(['active', 'retired']),
  lastVisitAt: isoDateTime.nullable(),
});
export type ServiceAquarium = z.infer<typeof serviceAquarium>;
export const serviceAquariumQuery = cursorQuery.extend({
  customerId: uuid.optional(),
  q: z.string().trim().max(80).optional(),
  status: z.enum(['active', 'retired']).optional(),
});

// Requests -------------------------------------------------------------------------------------

export const createServiceRequest = z
  .object({
    customerId: uuid,
    aquariumId: uuid.nullable().default(null),
    addressId: uuid.nullable().default(null),
    branchId: uuid.nullable().default(null),
    kind: serviceKind,
    description: text(2000),
    preferredFrom: isoDate.nullable().default(null),
    preferredTo: isoDate.nullable().default(null),
  })
  .refine((v) => !v.preferredFrom || !v.preferredTo || v.preferredFrom <= v.preferredTo, {
    message: 'The preferred dates are the wrong way round',
    path: ['preferredTo'],
  });

export const serviceRequest = z.object({
  id: uuid,
  number: z.string(),
  customer: customerRef,
  aquarium: named.nullable(),
  address: z.string().nullable(),
  branch: named.nullable(),
  kind: serviceKind,
  description: z.string(),
  preferredFrom: isoDate.nullable(),
  preferredTo: isoDate.nullable(),
  source: z.enum(['staff', 'customer_app']),
  /** For an app request, the customer's shared aquarium they asked about. */
  sharedAquarium: named.nullable(),
  status: requestStatus,
  closedReason: z.string().nullable(),
  createdAt: isoDateTime,
  createdBy: z.string().nullable(),
  quotations: z.array(z.object({ id: uuid, number: z.string(), status: quotationStatus, total: z.number() })),
  jobs: z.array(z.object({ id: uuid, number: z.string(), status: jobStatus, scheduledStart: isoDateTime })),
});
export type ServiceRequest = z.infer<typeof serviceRequest>;
export const serviceRequestQuery = cursorQuery.extend({
  status: requestStatus.optional(),
  customerId: uuid.optional(),
  q: z.string().trim().max(80).optional(),
});
export const closeRequest = z.object({ reason: text(500) });

// Quotations -----------------------------------------------------------------------------------

export const serviceLineInput = z.object({
  variantId: uuid,
  /** Defaults to the catalog name. */
  description: z.string().trim().min(1).max(200).nullable().default(null),
  quantity,
  /** VAT-inclusive, like shelf prices; defaults to the variant's price at the branch. */
  unitPrice: minorAmount.nullable().default(null),
});
export type ServiceLineInput = z.infer<typeof serviceLineInput>;

export const serviceLine = z.object({
  id: uuid,
  variantId: uuid,
  sku: z.string(),
  kind: z.enum(['product', 'service']),
  description: z.string(),
  quantity: z.number(),
  unitPrice: z.number().int(),
  amount: z.number().int(),
});
export type ServiceLine = z.infer<typeof serviceLine>;

export const quotationFields = z.object({
  requestId: uuid.nullable().default(null),
  customerId: uuid,
  aquariumId: uuid.nullable().default(null),
  branchId: uuid.nullable().default(null),
  validUntil: isoDate,
  notes: optText(2000),
  lines: z.array(serviceLineInput).min(1).max(50),
});
export const createQuotationRequest = quotationFields;
export const updateQuotationRequest = withoutDefaults(quotationFields)
  .omit({ requestId: true, customerId: true })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const serviceQuotation = z.object({
  id: uuid,
  number: z.string(),
  status: quotationStatus,
  request: ref.nullable(),
  customer: customerRef,
  aquarium: named.nullable(),
  branch: named.nullable(),
  validUntil: isoDate,
  notes: z.string().nullable(),
  lines: z.array(serviceLine),
  total: z.number().int(),
  currency: z.string(),
  sentAt: isoDateTime.nullable(),
  decidedAt: isoDateTime.nullable(),
  approvalMethod: approvalMethod.nullable(),
  decisionNote: z.string().nullable(),
  decidedBy: z.string().nullable(),
  createdAt: isoDateTime,
  jobs: z.array(z.object({ id: uuid, number: z.string(), status: jobStatus })),
});
export type ServiceQuotation = z.infer<typeof serviceQuotation>;
export const quotationQuery = cursorQuery.extend({
  status: quotationStatus.optional(),
  customerId: uuid.optional(),
  requestId: uuid.optional(),
});
/** Staff record the customer's answer given in person, by phone or in writing. */
export const recordQuotationDecisionRequest = z.object({
  approve: z.boolean(),
  method: z.enum(['in_person', 'phone', 'written']),
  note: optText(500),
});

// Jobs -----------------------------------------------------------------------------------------

export const scheduleJobRequest = z
  .object({
    /** From an approved quotation: customer, aquarium and lines come from it. */
    quotationId: uuid.nullable().default(null),
    requestId: uuid.nullable().default(null),
    customerId: uuid.nullable().default(null),
    aquariumId: uuid.nullable().default(null),
    addressId: uuid.nullable().default(null),
    branchId: uuid,
    /** Where materials are taken from; normally the technician's van. */
    warehouseId: uuid.nullable().default(null),
    kind: serviceKind,
    title: text(120),
    instructions: optText(2000),
    scheduledStart: isoDateTime,
    durationMinutes: z.number().int().min(15).max(1440).default(60),
    /** The first is the lead technician. */
    technicianIds: z.array(uuid).min(1).max(5),
    chargeMaterials: z.boolean().default(true),
  })
  .refine((v) => v.quotationId !== null || v.customerId !== null, {
    message: 'Choose a customer or an approved quotation',
    path: ['customerId'],
  })
  .refine((v) => new Set(v.technicianIds).size === v.technicianIds.length, {
    message: 'A technician is listed twice',
    path: ['technicianIds'],
  });
export const updateJobRequest = z
  .object({
    scheduledStart: isoDateTime,
    durationMinutes: z.number().int().min(15).max(1440),
    technicianIds: z
      .array(uuid)
      .min(1)
      .max(5)
      .refine((l) => new Set(l).size === l.length, 'A technician is listed twice'),
    warehouseId: uuid.nullable(),
    title: text(120),
    instructions: z.string().trim().max(2000).nullable(),
    chargeMaterials: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export const cancelJobRequest = z.object({ reason: text(500) });

export const readingInput = z
  .object({ parameter: waterParameter, value: z.number(), method: testMethod })
  .superRefine((v, ctx) => {
    const err = validParameterValue(v.parameter, v.value);
    if (err) ctx.addIssue({ code: 'custom', message: err, path: ['value'] });
  });
export const serviceReading = z.object({
  parameter: waterParameter,
  value: z.number(),
  method: testMethod,
  evaluation: readingEvaluation,
  range: z.object({ min: z.number(), max: z.number() }).nullable(),
});
export type ServiceReading = z.infer<typeof serviceReading>;

export const materialInput = z.object({
  clientUuid: uuid,
  variantId: uuid,
  /** Defaults to the job's stock location. */
  warehouseId: uuid.nullable().default(null),
  quantity,
  billable: z.boolean().default(true),
});
export const serviceMaterial = z.object({
  id: uuid,
  variantId: uuid,
  sku: z.string(),
  name: z.string(),
  warehouse: named,
  quantity: z.number(),
  billable: z.boolean(),
  status: materialStatus,
  /** Cost taken from stock, minor units; null until posted. */
  cost: z.number().int().nullable(),
});
export type ServiceMaterial = z.infer<typeof serviceMaterial>;

export const servicePhoto = z.object({
  id: uuid,
  kind: servicePhotoKind,
  caption: z.string().nullable(),
  width: z.number().int(),
  height: z.number().int(),
  url: z.string().nullable(),
  createdAt: isoDateTime,
});
export type ServicePhoto = z.infer<typeof servicePhoto>;
export const servicePhotoQuery = z.object({
  clientUuid: uuid,
  kind: servicePhotoKind.default('other'),
  caption: z.string().trim().max(200).optional(),
});

export const serviceTask = z.union([maintenanceTask, serviceKind]);

/**
 * One technician's record for a job, sent from the staff app (online or after being offline).
 * `complete: false` only marks the job started. A completing record carries the work.
 */
export const workRecord = z
  .object({
    clientUuid: uuid,
    jobId: uuid,
    startedAt: isoDateTime,
    completedAt: isoDateTime.nullable().default(null),
    complete: z.boolean(),
    summary: optText(4000),
    tasks: z.array(serviceTask).max(20).default([]),
    readings: z
      .array(readingInput)
      .max(11)
      .default([])
      .refine((l) => new Set(l.map((r) => r.parameter)).size === l.length, 'A parameter is listed twice'),
    materials: z.array(materialInput).max(50).default([]),
  })
  .refine((v) => !v.complete || v.completedAt !== null, {
    message: 'A completed job needs its finishing time',
    path: ['completedAt'],
  })
  .refine((v) => v.completedAt === null || Date.parse(v.completedAt) >= Date.parse(v.startedAt), {
    message: 'The job cannot finish before it starts',
    path: ['completedAt'],
  })
  .refine((v) => v.complete || (v.readings.length === 0 && v.materials.length === 0), {
    message: 'Readings and materials are sent with the completed job',
    path: ['complete'],
  });
export type WorkRecord = z.infer<typeof workRecord>;

export const syncWorkRequest = z.object({ records: z.array(workRecord).min(1).max(SYNC_BATCH_MAX) });
export const syncWorkResult = z.object({
  results: z.array(
    z.object({
      clientUuid: uuid,
      jobId: uuid,
      status: z.enum(['applied', 'duplicate', 'conflict', 'rejected']),
      issues: z.array(z.object({ id: uuid, kind: syncIssueKind })),
      error: z.object({ code: z.string(), message: z.string() }).nullable(),
    }),
  ),
});
export type SyncWorkResult = z.infer<typeof syncWorkResult>;

export const serviceJob = z.object({
  id: uuid,
  number: z.string(),
  status: jobStatus,
  kind: serviceKind,
  title: z.string(),
  instructions: z.string().nullable(),
  customer: customerRef.extend({ phone: z.string().nullable() }),
  address: z.string().nullable(),
  aquarium: z
    .object({
      id: uuid,
      name: z.string(),
      waterType,
      volumeLiters: z.number().nullable(),
      profile: named.nullable(),
    })
    .nullable(),
  branch: named,
  warehouse: named.nullable(),
  scheduledStart: isoDateTime,
  durationMinutes: z.number().int(),
  technicians: z.array(z.object({ userId: uuid, name: z.string(), lead: z.boolean() })),
  billing: jobBilling,
  chargeMaterials: z.boolean(),
  request: ref.nullable(),
  quotation: ref.nullable(),
  contract: ref.nullable(),
  startedAt: isoDateTime.nullable(),
  completedAt: isoDateTime.nullable(),
  summary: z.string().nullable(),
  tasks: z.array(serviceTask),
  readings: z.array(serviceReading),
  photos: z.array(servicePhoto),
  materials: z.array(serviceMaterial),
  cancelledReason: z.string().nullable(),
  report: ref.nullable(),
  bill: ref.extend({ status: billStatus }).nullable(),
  openIssues: z.number().int(),
});
export type ServiceJob = z.infer<typeof serviceJob>;
export const serviceJobSummary = serviceJob.pick({
  id: true,
  number: true,
  status: true,
  kind: true,
  title: true,
  customer: true,
  address: true,
  branch: true,
  scheduledStart: true,
  durationMinutes: true,
  technicians: true,
  openIssues: true,
});
export type ServiceJobSummary = z.infer<typeof serviceJobSummary>;
export const jobQuery = cursorQuery.extend({
  status: jobStatus.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  technicianId: uuid.optional(),
  customerId: uuid.optional(),
  branchId: uuid.optional(),
});

/** What the staff app keeps for offline work: the technician's jobs and what they need on site. */
export const technicianJob = serviceJob.extend({
  /** Reference ranges from the aquarium's water profile. */
  ranges: z.array(z.object({ parameter: waterParameter, min: z.number(), max: z.number() })),
  lastReadings: z.array(z.object({ parameter: waterParameter, value: z.number(), measuredAt: isoDateTime })),
});
export type TechnicianJob = z.infer<typeof technicianJob>;
export const technicianPack = z.object({
  generatedAt: isoDateTime,
  tenant: z.object({ id: uuid, name: z.string(), currency: z.string(), timeZone: z.string() }),
  jobs: z.array(technicianJob),
  /** Products on hand at the stock locations of those jobs, for recording materials offline. */
  stock: z.array(
    z.object({
      warehouseId: uuid,
      variantId: uuid,
      sku: z.string(),
      name: z.string(),
      unit: z.string(),
      onHand: z.number(),
      barcodes: z.array(z.string()),
    }),
  ),
});
export type TechnicianPack = z.infer<typeof technicianPack>;
export const technicianPackQuery = z.object({
  days: z.coerce.number().int().min(1).max(30).default(TECHNICIAN_PACK_DAYS),
});

// Sync issues ----------------------------------------------------------------------------------

export const syncIssue = z.object({
  id: uuid,
  kind: syncIssueKind,
  status: z.enum(['open', 'resolved']),
  job: ref,
  technician: z.string(),
  reason: z.string().nullable(),
  material: serviceMaterial.nullable(),
  createdAt: isoDateTime,
  resolution: z.enum(['applied', 'discarded', 'posted_from_stock', 'written_off']).nullable(),
  resolvedAt: isoDateTime.nullable(),
  resolvedBy: z.string().nullable(),
  note: z.string().nullable(),
});
export type SyncIssue = z.infer<typeof syncIssue>;
export const syncIssueQuery = cursorQuery.extend({ status: z.enum(['open', 'resolved']).optional() });
export const resolveSyncIssueRequest = z
  .object({
    /** job_changed: apply or discard the record; stock_shortfall: post from stock or write off. */
    action: z.enum(['apply', 'discard', 'post_from_stock', 'write_off']),
    warehouseId: uuid.nullable().default(null),
    note: optText(500),
  })
  .refine((v) => v.action !== 'write_off' || v.note !== null, {
    message: 'Say why the material is not taken from stock',
    path: ['note'],
  });

// Reports --------------------------------------------------------------------------------------

export const serviceReportSnapshot = z.object({
  shop: z.string(),
  customer: z.string(),
  address: z.string().nullable(),
  aquarium: z.string().nullable(),
  job: z.object({ number: z.string(), kind: serviceKind, title: z.string() }),
  technicians: z.array(z.string()),
  startedAt: isoDateTime,
  completedAt: isoDateTime,
  summary: z.string().nullable(),
  tasks: z.array(z.string()),
  readings: z.array(serviceReading.extend({ name: z.string(), unit: z.string() })),
  materials: z.array(z.object({ name: z.string(), quantity: z.number(), unit: z.string() })),
  photoIds: z.array(uuid),
});
export type ServiceReportSnapshot = z.infer<typeof serviceReportSnapshot>;
export const serviceReport = z.object({
  id: uuid,
  number: z.string(),
  jobId: uuid,
  createdAt: isoDateTime,
  report: serviceReportSnapshot,
  photos: z.array(servicePhoto),
});
export type ServiceReport = z.infer<typeof serviceReport>;

// Bills ----------------------------------------------------------------------------------------

export const serviceBill = z.object({
  id: uuid,
  number: z.string(),
  status: billStatus,
  customer: customerRef,
  branch: named,
  job: ref.nullable(),
  contract: ref.extend({ period: z.string().nullable() }).nullable(),
  lines: z.array(serviceLine),
  total: z.number().int(),
  currency: z.string(),
  createdAt: isoDateTime,
  sale: z.object({ id: uuid, invoiceNumber: z.string() }).nullable(),
  cancelledReason: z.string().nullable(),
});
export type ServiceBill = z.infer<typeof serviceBill>;
export const billQuery = cursorQuery.extend({
  status: billStatus.optional(),
  branchId: uuid.optional(),
  customerId: uuid.optional(),
  q: z.string().trim().max(80).optional(),
});
export const updateBillRequest = z.object({ lines: z.array(serviceLineInput).min(1).max(BILL_LINES_MAX) });
export const cancelBillRequest = z.object({ reason: text(500) });

// Contracts ------------------------------------------------------------------------------------

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');

export const contractFields = z.object({
  customerId: uuid,
  aquariumId: uuid,
  branchId: uuid,
  warehouseId: uuid.nullable().default(null),
  title: text(120),
  instructions: optText(2000),
  intervalDays: z.number().int().min(1).max(365),
  visitTime: hhmm,
  durationMinutes: z.number().int().min(15).max(1440).default(60),
  technicianId: uuid.nullable().default(null),
  startsOn: isoDate,
  endsOn: isoDate.nullable().default(null),
  billing: contractBilling,
  /** Monthly billing: the fee and the service catalog item it is sold as. */
  monthlyFee: minorAmount.nullable().default(null),
  feeVariantId: uuid.nullable().default(null),
  /** Per-visit billing: what each visit bills (billable materials are added). */
  lines: z.array(serviceLineInput).max(30).default([]),
  chargeMaterials: z.boolean().default(true),
});
type ContractShape = Partial<z.infer<typeof contractFields>>;
const monthlyRule = (v: ContractShape) =>
  v.billing !== 'monthly' || (v.monthlyFee != null && v.feeVariantId != null);
const datesRule = (v: ContractShape) => !v.endsOn || !v.startsOn || v.endsOn >= v.startsOn;
export const createContractRequest = contractFields
  .refine(monthlyRule, {
    message: 'A monthly contract needs its fee and the service item it is billed as',
    path: ['monthlyFee'],
  })
  .refine(datesRule, { message: 'The contract ends before it starts', path: ['endsOn'] });
export const updateContractRequest = withoutDefaults(contractFields)
  .omit({ customerId: true, startsOn: true })
  .partial()
  .extend({ status: contractStatus.optional() })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const serviceContract = z.object({
  id: uuid,
  number: z.string(),
  status: contractStatus,
  customer: customerRef,
  aquarium: named,
  branch: named,
  warehouse: named.nullable(),
  title: z.string(),
  instructions: z.string().nullable(),
  intervalDays: z.number().int(),
  visitTime: z.string(),
  durationMinutes: z.number().int(),
  technician: z.object({ userId: uuid, name: z.string() }).nullable(),
  startsOn: isoDate,
  endsOn: isoDate.nullable(),
  billing: contractBilling,
  monthlyFee: z.number().int().nullable(),
  feeVariant: z.object({ id: uuid, sku: z.string(), name: z.string() }).nullable(),
  lines: z.array(serviceLine),
  chargeMaterials: z.boolean(),
  scheduledThrough: isoDate.nullable(),
  nextBillOn: isoDate.nullable(),
  currency: z.string(),
  createdAt: isoDateTime,
  upcoming: z.array(
    z.object({ id: uuid, number: z.string(), status: jobStatus, scheduledStart: isoDateTime }),
  ),
});
export type ServiceContract = z.infer<typeof serviceContract>;
export const contractQuery = cursorQuery.extend({
  status: contractStatus.optional(),
  customerId: uuid.optional(),
});

/** Pure: visit dates from `from` (inclusive) every `intervalDays` counted from the start, up to `until`. */
export function contractVisitDates(
  c: { startsOn: string; endsOn: string | null; intervalDays: number },
  from: string,
  until: string,
): string[] {
  const day = 86_400_000;
  const start = Date.parse(`${c.startsOn}T00:00:00Z`);
  const lo = Math.max(start, Date.parse(`${from}T00:00:00Z`));
  const hi = Math.min(
    Date.parse(`${until}T00:00:00Z`),
    c.endsOn ? Date.parse(`${c.endsOn}T00:00:00Z`) : Infinity,
  );
  const step = c.intervalDays * day;
  const out: string[] = [];
  for (let t = start + Math.ceil((lo - start) / step) * step; t <= hi; t += step)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

// The customer app -----------------------------------------------------------------------------

export const myServiceRequestCreate = z
  .object({
    kind: serviceKind,
    description: text(2000),
    /** One of the customer's aquariums shared with this shop. */
    sharedAquariumId: uuid.nullable().default(null),
    preferredFrom: isoDate.nullable().default(null),
    preferredTo: isoDate.nullable().default(null),
  })
  .refine((v) => !v.preferredFrom || !v.preferredTo || v.preferredFrom <= v.preferredTo, {
    message: 'The preferred dates are the wrong way round',
    path: ['preferredTo'],
  });

export const myQuotation = z.object({
  id: uuid,
  number: z.string(),
  status: quotationStatus,
  validUntil: isoDate,
  notes: z.string().nullable(),
  lines: z.array(
    z.object({ description: z.string(), quantity: z.number(), unitPrice: z.number(), amount: z.number() }),
  ),
  total: z.number().int(),
  currency: z.string(),
  sentAt: isoDateTime.nullable(),
  decidedAt: isoDateTime.nullable(),
});
export type MyQuotation = z.infer<typeof myQuotation>;
export const myServices = z.object({
  requests: z.array(
    z.object({
      id: uuid,
      number: z.string(),
      kind: serviceKind,
      description: z.string(),
      status: requestStatus,
      createdAt: isoDateTime,
      quotations: z.array(myQuotation),
      jobs: z.array(z.object({ number: z.string(), status: jobStatus, scheduledStart: isoDateTime })),
    }),
  ),
  reports: z.array(z.object({ id: uuid, number: z.string(), title: z.string(), completedAt: isoDateTime })),
  upcoming: z.array(z.object({ number: z.string(), title: z.string(), scheduledStart: isoDateTime })),
});
export type MyServices = z.infer<typeof myServices>;
export const myQuotationDecision = z.object({ approve: z.boolean(), note: optText(500) });
