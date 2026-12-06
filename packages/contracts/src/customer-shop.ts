import { z } from 'zod';
import { assistantSource, careAnswer } from './assistants.js';
import { compatibilityResult } from './compatibility.js';
import { cursorQuery, isoDateTime, uuid } from './common.js';
import { LOYALTY_KINDS } from './crm.js';
import {
  aiPhoto,
  compatibilityExplanation,
  IDENTIFY_MAX_PHOTOS,
  identificationOutcome,
} from './identification.js';
import { waterType } from './knowledge.js';
import { customerAppSettings, LINK_CODE_ALPHABET, linkedCustomer, shopLink } from './customer-app.js';
import { TENDER_METHODS } from './pos.js';

/**
 * The customer app and the shops it links to (Milestone 10b, ADR-037).
 *
 * - CRM link: the shop proposes which of its customer records a linked app customer is; the customer
 *   approves or declines it in the app, and either side can end it. While it is linked, the app
 *   shows every sale on that record at that shop (receipts, returns, points) and a member card the
 *   cashier scans to attach the customer to a sale.
 * - Customer AI: identification, the care assistant and worded compatibility run on a linked shop's
 *   AI credits, only when that shop has switched customer AI on, within a monthly cap per customer
 *   that the shop sets. The rule-based compatibility check needs no shop and costs nothing.
 *
 * What a customer asks the AI, their photos and the answers are the customer's own: the shop's
 * request log shows only the feature, the cost and who asked (owner decisions 2026-12-06).
 */

// The shop's settings ---------------------------------------------------------------------------

/** Suggested monthly cap per customer, in AI credits (1 credit = US$0.01 of provider cost). */
export const CUSTOMER_AI_DEFAULT_CAP = 50;
export const CUSTOMER_AI_MAX_CAP = 10_000;
/** The AI features a customer may use, all on the shop's credits. */
export const CUSTOMER_AI_FEATURES = [
  'identification',
  'care_assistant',
  'compatibility_explanation',
] as const;
export type CustomerAiFeature = (typeof CUSTOMER_AI_FEATURES)[number];

export const customerAiSettings = z.object({
  /** Off until the shop switches it on. */
  enabled: z.boolean(),
  monthlyCapCredits: z.number().int(),
  /** Credits the shop's customers used through the app this month (shop's time zone). */
  usedThisMonth: z.number(),
  /** Customers who used AI through the app this month. */
  customersThisMonth: z.number().int(),
});
export type CustomerAiSettings = z.infer<typeof customerAiSettings>;

export const updateCustomerAppSettingsRequest = z
  .object({
    aiEnabled: z.boolean(),
    aiMonthlyCapCredits: z.number().int().min(1).max(CUSTOMER_AI_MAX_CAP),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

// CRM link ---------------------------------------------------------------------------------------

export const CRM_LINK_STATUSES = {
  proposed: 'Waiting for the customer',
  linked: 'Linked',
  declined: 'Declined by the customer',
  withdrawn: 'Withdrawn by the shop',
  ended: 'Ended',
} as const;
export type CrmLinkStatus = keyof typeof CRM_LINK_STATUSES;
export const crmLinkStatus = z.enum(Object.keys(CRM_LINK_STATUSES) as [CrmLinkStatus, ...CrmLinkStatus[]]);

/** The shop's view of a CRM link (the latest one on a customer link). */
export const shopCrmLink = z.object({
  id: uuid,
  status: crmLinkStatus,
  customer: z.object({ id: uuid, code: z.string(), name: z.string() }),
  proposedAt: isoDateTime,
  decidedAt: isoDateTime.nullable(),
  endedAt: isoDateTime.nullable(),
  endedBy: z.enum(['customer', 'shop']).nullable(),
});
export type ShopCrmLink = z.infer<typeof shopCrmLink>;

export const proposeCrmLinkRequest = z.object({ customerId: uuid });

/** The customer's view: open requests and the current link. */
export const myCrmLink = z.object({
  id: uuid,
  status: z.enum(['proposed', 'linked']),
  customerCode: z.string(),
  customerName: z.string(),
  proposedAt: isoDateTime,
  decidedAt: isoDateTime.nullable(),
});
export type MyCrmLink = z.infer<typeof myCrmLink>;

export const decideCrmLinkRequest = z.object({ accept: z.boolean() });
export const crmDecisionResult = z.object({
  status: z.enum(['linked', 'declined']),
  /** The link now, when approved. */
  crm: myCrmLink.nullable(),
});
export type CrmDecisionResult = z.infer<typeof crmDecisionResult>;

/**
 * A member code: "M" then 12 characters from the link-code alphabet, shown as M-XXXX-XXXX-XXXX.
 * The member QR holds the code itself, so a 2D scanner types it into the till's customer search.
 */
export const MEMBER_CODE_LENGTH = 12;
export const memberCode = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase().replace(/[\s-]/g, ''))
  .pipe(
    z.string().regex(new RegExp(`^M[${LINK_CODE_ALPHABET}]{${MEMBER_CODE_LENGTH}}$`), 'Not a member code'),
  );
export function formatMemberCode(code: string): string {
  return `M-${code.slice(1, 5)}-${code.slice(5, 9)}-${code.slice(9)}`;
}
/** True when a till search term looks like a member code (scanned or typed). */
export function isMemberCode(term: string): boolean {
  return memberCode.safeParse(term).success;
}

export const memberCard = z.object({
  shop: z.object({ id: uuid, name: z.string() }),
  customerCode: z.string(),
  customerName: z.string(),
  /** Formatted for reading out; the QR holds `qr`. */
  code: z.string(),
  qr: z.string(),
});
export type MemberCard = z.infer<typeof memberCard>;

// Purchase history and loyalty -------------------------------------------------------------------

export const purchaseSummary = z.object({
  id: uuid,
  invoiceNumber: z.string(),
  soldAt: isoDateTime,
  branchName: z.string(),
  currency: z.string(),
  total: z.number().int(),
  status: z.enum(['completed', 'voided']),
  items: z.number().int(),
  pointsEarned: z.number().int(),
  pointsRedeemed: z.number().int(),
  /** Refunded by returns, in minor units. */
  refunded: z.number().int(),
});
export type PurchaseSummary = z.infer<typeof purchaseSummary>;
export const purchasePage = z.object({ items: z.array(purchaseSummary), nextCursor: z.string().nullable() });
export const purchaseQuery = cursorQuery;

export const purchaseDetail = purchaseSummary.extend({
  subtotal: z.number().int(),
  discountTotal: z.number().int(),
  vatAmount: z.number().int(),
  lines: z.array(
    z.object({
      lineNo: z.number().int(),
      description: z.string(),
      sku: z.string(),
      quantity: z.number(),
      unitPrice: z.number().int(),
      discount: z.number().int(),
      net: z.number().int(),
    }),
  ),
  payments: z.array(z.object({ method: z.enum(TENDER_METHODS), amount: z.number().int() })),
  returns: z.array(
    z.object({
      id: uuid,
      returnNumber: z.string(),
      at: isoDateTime,
      reason: z.string(),
      refundTotal: z.number().int(),
      lines: z.array(z.object({ description: z.string(), quantity: z.number(), amount: z.number().int() })),
    }),
  ),
});
export type PurchaseDetail = z.infer<typeof purchaseDetail>;

export const myLoyalty = z.object({
  /** False when the shop does not run a loyalty programme (the history may still show old points). */
  enabled: z.boolean(),
  points: z.number().int(),
  /** What the points are worth at the till, in minor units of `currency`. */
  value: z.number().int(),
  currency: z.string(),
  /** Points expiring within 30 days. */
  expiringSoon: z.number().int(),
  /** Spend that earns one point, and what a point is worth, in minor units. */
  earnAmount: z.number().int(),
  pointValue: z.number().int(),
  items: z.array(
    z.object({
      id: uuid,
      kind: z.enum(LOYALTY_KINDS),
      points: z.number().int(),
      saleId: uuid.nullable(),
      invoiceNumber: z.string().nullable(),
      expiresAt: isoDateTime.nullable(),
      at: isoDateTime,
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type MyLoyalty = z.infer<typeof myLoyalty>;

// Customer AI ------------------------------------------------------------------------------------

/** Whether the customer may use AI through a linked shop now, and what is left of their cap. */
export const shopAiAccess = z.object({
  available: z.boolean(),
  /** Why not, in the error-code vocabulary (customer_ai_off, ai_credits_exhausted, …); null when available. */
  reason: z.string().nullable(),
  capCredits: z.number().int().nullable(),
  /** This customer's credits used at this shop this month. */
  usedCredits: z.number(),
});
export type ShopAiAccess = z.infer<typeof shopAiAccess>;

export const customerIdentifyRequest = z.object({
  /** The linked shop whose AI credits pay for it. */
  linkId: uuid,
  photoIds: z
    .array(uuid)
    .min(1)
    .max(IDENTIFY_MAX_PHOTOS)
    .refine((ids) => new Set(ids).size === ids.length, 'A photo is listed twice'),
  /** The customer's aquarium it lives in; its water type is used when `waterType` is not given. */
  aquariumId: uuid.nullable().default(null),
  waterType: waterType.nullable().default(null),
  notes: z.string().trim().max(500).nullable().default(null),
});

export const customerIdentification = identificationOutcome.extend({
  id: uuid,
  shop: z.object({ id: uuid, name: z.string() }).nullable(),
  aquarium: z.object({ id: uuid, name: z.string() }).nullable(),
  waterType: waterType.nullable(),
  notes: z.string().nullable(),
  photos: z.array(aiPhoto),
  model: z.string(),
  createdAt: isoDateTime,
});
export type CustomerIdentification = z.infer<typeof customerIdentification>;
export const customerIdentificationSummary = z.object({
  id: uuid,
  status: identificationOutcome.shape.status,
  topScientificName: z.string().nullable(),
  topCommonName: z.string().nullable(),
  topConfidence: z.number().nullable(),
  photos: z.number().int(),
  createdAt: isoDateTime,
});
export const customerIdentificationPage = z.object({
  items: z.array(customerIdentificationSummary),
  nextCursor: z.string().nullable(),
});

/** A new care question: `linkId` chooses the shop whose AI answers the whole thread. */
export const customerCareStartRequest = z.object({
  linkId: uuid,
  aquariumId: uuid.nullable().default(null),
  speciesId: uuid.nullable().default(null),
  message: z.string().trim().min(1).max(2000),
});
export const customerCareFollowUpRequest = z.object({ message: z.string().trim().min(1).max(2000) });

export const customerThreadSummary = z.object({
  id: uuid,
  title: z.string(),
  shop: z.object({ id: uuid, name: z.string() }).nullable(),
  aquarium: z.object({ id: uuid, name: z.string() }).nullable(),
  species: z.object({ id: uuid, scientificName: z.string(), commonName: z.string().nullable() }).nullable(),
  messageCount: z.number().int(),
  lastMessageAt: isoDateTime,
  expiresAt: isoDateTime,
});
export type CustomerThreadSummary = z.infer<typeof customerThreadSummary>;
export const customerThreadPage = z.object({
  items: z.array(customerThreadSummary),
  nextCursor: z.string().nullable(),
});
export const customerThread = customerThreadSummary.extend({
  messages: z.array(
    z.object({
      id: uuid,
      role: z.enum(['user', 'assistant']),
      text: z.string().nullable(),
      answer: careAnswer.nullable(),
      sources: z.array(assistantSource),
      createdAt: isoDateTime,
    }),
  ),
});
export type CustomerThread = z.infer<typeof customerThread>;

// Compatibility for an aquarium ------------------------------------------------------------------

/** Species the customer is thinking of adding; the aquarium's own inhabitants are always included. */
export const aquariumCompatibilityRequest = z.object({
  add: z
    .array(
      z.object({ speciesId: uuid, quantity: z.number().int().min(1).max(10_000).nullable().default(null) }),
    )
    .max(30)
    .default([]),
});
export const aquariumCompatibilityExplainRequest = aquariumCompatibilityRequest.extend({ linkId: uuid });

export const aquariumCompatibility = compatibilityResult.omit({ tank: true }).extend({
  aquarium: z.object({ id: uuid, name: z.string(), waterType, volumeLiters: z.number().nullable() }),
  /** Inhabitants without a published species: the rules cannot check them. */
  notChecked: z.array(z.object({ id: uuid, name: z.string() })),
});
export type AquariumCompatibility = z.infer<typeof aquariumCompatibility>;
export const aquariumCompatibilityExplanation = z.object({
  result: aquariumCompatibility,
  explanation: compatibilityExplanation.shape.explanation.omit({ aiRequestId: true }),
});
export type AquariumCompatibilityExplanation = z.infer<typeof aquariumCompatibilityExplanation>;

// Views that add 10b's parts to 10a's -------------------------------------------------------------

/** GET /me/shops: a shop link with its CRM link and whether its AI is open to the customer. */
export const myShop = shopLink.extend({ crm: myCrmLink.nullable(), ai: shopAiAccess });
export type MyShop = z.infer<typeof myShop>;
export const myShopList = z.object({ items: z.array(myShop) });

/** GET /customer-app/settings with the customer AI settings. */
export const customerAppSettingsView = customerAppSettings.extend({ ai: customerAiSettings });
export type CustomerAppSettingsView = z.infer<typeof customerAppSettingsView>;

/** GET /customer-app/customers: each linked customer with the latest CRM link. */
export const linkedCustomerView = linkedCustomer.extend({ crm: shopCrmLink.nullable() });
export type LinkedCustomerView = z.infer<typeof linkedCustomerView>;
export const linkedCustomerViewPage = z.object({
  items: z.array(linkedCustomerView),
  nextCursor: z.string().nullable(),
});
