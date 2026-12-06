import type { Tx } from './client.js';
import { auditLogs, outboxEvents } from './schema.js';

export interface AuditInput {
  tenantId: string | null;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  /** Ids and field names only. Never secrets, tokens, passwords or images. */
  metadata?: Record<string, unknown>;
  ip?: string | null;
}

/** Writes an audit row. Call it in the same transaction as the change it records. */
export async function appendAudit(tx: Tx, input: AuditInput): Promise<void> {
  await tx.insert(auditLogs).values({
    tenantId: input.tenantId,
    actorUserId: input.actorUserId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    metadata: input.metadata ?? {},
    ip: input.ip ?? null,
  });
}

/**
 * Domain event types and their payloads. The worker's relay publishes them after commit (ADR-005).
 * Payloads hold what a consumer needs and no secrets: emailed tokens are re-derived from ids.
 */
export interface EventPayloads {
  'user.registered': { userId: string; email: string; name: string; tokenId: string };
  'user.verification_requested': { userId: string; email: string; name: string; tokenId: string };
  /** Someone signed up with an address that already has an account; the owner is told by email. */
  'user.registration_existing': { userId: string; email: string; name: string };
  'user.password_reset_requested': { userId: string; email: string; name: string; tokenId: string };
  'user.password_changed': { userId: string; email: string; name: string };
  'invitation.created': {
    invitationId: string;
    email: string;
    tenantName: string;
    inviterName: string;
    expiresAt: string;
  };
  /**
   * A shop invited someone to order online for a wholesale customer (ADR-040). The link's token is
   * re-derived from buyerId and expiresAt ('buyer_invitation'); only its hash is stored.
   */
  'wholesale_buyer.invited': {
    buyerId: string;
    email: string;
    shopName: string;
    business: string;
    inviterName: string;
    expiresAt: string;
  };
  'subscription.trial_started': { tenantId: string; planCode: string; trialEndsAt: string };
  /** Spec §15 lifecycle: activated, upgraded, downgraded, canceled, past due, changed by the platform. */
  'subscription.changed': {
    tenantId: string;
    change: 'activated' | 'upgraded' | 'downgraded' | 'plan_changed' | 'canceled' | 'past_due' | 'updated';
    fromPlanCode: string | null;
    toPlanCode: string;
    status: string;
  };
  'tenant.suspended': { tenantId: string; reason: string };
  'tenant.reactivated': { tenantId: string };
  'support_access.granted': { tenantId: string; grantId: string; staffUserId: string; expiresAt: string };
  /**
   * Stock documents that change stock value (Milestone 3). Finance (Milestone 5) posts journal
   * entries from them; values are minor units of the tenant's base currency.
   */
  'stock_adjustment.posted': { adjustmentId: string; warehouseId: string; reason: string; value: number };
  'stock_count.posted': { countId: string; warehouseId: string; differenceValue: number };
  'stock_transfer.dispatched': {
    transferId: string;
    fromWarehouseId: string;
    toWarehouseId: string;
    value: number;
  };
  'stock_transfer.received': {
    transferId: string;
    toWarehouseId: string;
    value: number;
    shortageValue: number;
  };
  'goods_receipt.posted': {
    receiptId: string;
    supplierId: string;
    warehouseId: string;
    purchaseOrderId: string | null;
    goodsTotal: number;
    chargesTotal: number;
  };
  'purchase_return.posted': { returnId: string; supplierId: string; creditTotal: number; stockValue: number };
  'supplier_invoice.recorded': { invoiceId: string; supplierId: string; total: number; dueDate: string };
  'supplier_invoice.voided': { invoiceId: string; supplierId: string };
  'purchase_order.approved': { purchaseOrderId: string; supplierId: string; total: number };
  /**
   * POS (Milestone 4a). Finance (Milestone 5) posts revenue, VAT, cost of goods sold and cash from
   * these; amounts are minor units of the tenant's base currency.
   */
  'sale.completed': {
    saleId: string;
    terminalId: string;
    branchId: string;
    total: number;
    vatAmount: number;
    discountTotal: number;
    cost: number;
    /** Includes 'points' (loyalty redeemed) and 'account' (charged to the customer's account). */
    payments: { method: string; amount: number }[];
    customerId: string | null;
    pointsEarned: number;
    pointsRedeemed: number;
  };
  'sale.voided': { saleId: string; terminalId: string; total: number; cost: number };
  'sale.returned': {
    returnId: string;
    saleId: string;
    terminalId: string;
    refundTotal: number;
    vatAmount: number;
    refundMethod: string;
    restockValue: number;
    /** Parts of refundTotal given back as points and to the customer's account (ADR-024). */
    pointsRefund: number;
    accountRefund: number;
    pointsReversed: number;
  };
  'cash_session.closed': {
    sessionId: string;
    terminalId: string;
    expectedCash: number;
    countedCash: number;
  };
  /** Offline sales (Milestone 4b, ADR-023): the reconciliation queue. */
  'pos_exception.opened': {
    exceptionId: string;
    kind: 'stock_shortfall' | 'late_sale' | 'price_difference';
    saleId: string;
    terminalId: string;
    branchId: string;
  };
  /** cost: the stock value taken out when a shortfall is settled (cost of goods sold for finance). */
  'pos_exception.resolved': {
    exceptionId: string;
    kind: 'stock_shortfall' | 'late_sale' | 'price_difference';
    resolution: 'posted_from_stock' | 'stock_found' | 'acknowledged';
    saleId: string;
    terminalId: string;
    cost: number;
  };
  'z_reading.posted': { zReadingId: string; terminalId: string; businessDate: string; netSales: number };
  /**
   * Customers (Milestone 5a, ADR-024). Finance (Milestone 5b) books collections against receivables
   * and loyalty expiries and adjustments against the points liability.
   */
  'customer_payment.recorded': { paymentId: string; customerId: string; amount: number; method: string };
  'customer_payment.voided': { paymentId: string; customerId: string; amount: number };
  'customer_account.adjusted': {
    entryId: string;
    customerId: string;
    kind: 'adjustment' | 'opening';
    amount: number;
  };
  'loyalty.points_adjusted': { customerId: string; kind: 'adjustment' | 'opening'; points: number };
  /** Written by app_post_points() when points pass their expiry. */
  'loyalty.points_expired': { customerId: string; points: number };
  /** A movement took a variant to or below its reorder level in a warehouse. */
  'inventory.low_stock': { variantId: string; warehouseId: string; onHand: number; reorderLevel: number };
  // Finance (Milestone 5b, ADR-025). Automatic entries are not events: their documents already are.
  'journal.posted': { entryId: string; number: string; entryDate: string; total: number };
  'journal.reversed': { entryId: string; reversalId: string };
  'finance.period_locked': { lockedThrough: string | null; previous: string | null };
  'expense.recorded': {
    expenseId: string;
    amount: number;
    vatAmount: number;
    categoryId: string;
    branchId: string | null;
    paid: boolean;
  };
  'expense.paid': { expenseId: string; amount: number; paidOn: string };
  'expense.voided': { expenseId: string; amount: number };
  'supplier_payment.recorded': { paymentId: string; supplierId: string; amount: number; creditsUsed: number };
  'supplier_payment.voided': { paymentId: string; supplierId: string; amount: number };
  // Livestock and species knowledge (Milestone 6a, ADR-027, ADR-028). Values are minor units.
  'species.published': { speciesId: string; version: number };
  'livestock.batch_created': {
    batchId: string;
    listingId: string;
    warehouseId: string;
    origin: string;
    quantity: number;
    value: number;
    status: string;
  };
  'livestock.status_changed': {
    batchId: string;
    fromStatus: string;
    toStatus: string;
    earlyRelease: boolean;
  };
  /** Feeds mortality-rate analytics and, from Milestone 7, tank health alerts. */
  'livestock.mortality_recorded': {
    mortalityId: string;
    batchId: string;
    listingId: string;
    tankId: string | null;
    quantity: number;
    cause: string;
    headCost: number;
    bookedLoss: number;
  };
  'livestock.mortality_voided': { mortalityId: string; batchId: string; quantity: number };
  // Milestone 6b (ADR-029).
  'livestock.transferred': {
    transferId: string;
    batchId: string;
    fromTankId: string | null;
    toTankId: string | null;
    quantity: number;
  };
  'livestock.written_down': { writeDownId: string; batchId: string; amount: number };
  /** Heads that arrived dead on a goods receipt: a claim against the supplier. */
  'livestock.dead_on_arrival': {
    receiptId: string;
    supplierId: string;
    listingId: string;
    quantity: number;
    value: number;
  };
  // Aquatic care (Milestone 7a).
  'water_profile.published': { profileId: string; version: number };
  /** A person recorded values outside the tank's effective range (never from one sensor reading). */
  'water.out_of_range': {
    tankId: string;
    testId: string;
    values: { parameter: string; value: number; evaluation: string }[];
  };
  'tank.maintenance_recorded': { logId: string; tankId: string; task: string; scheduleId: string | null };
  'health.observation_recorded': {
    observationId: string;
    batchId: string;
    severity: string;
    symptoms: string[];
  };
  'health.treatment_started': { treatmentId: string; batchIds: string[]; tankId: string | null };
  'health.dose_recorded': { treatmentId: string; doseId: string; cost: number };
  'health.treatment_closed': { treatmentId: string; outcome: string };
  // Breeding (Milestone 7b, ADR-031). Values are minor units.
  'breeding.pair_registered': { pairId: string; kind: string; parentBatchIds: string[] };
  'breeding.pair_retired': { pairId: string };
  'breeding.broodstock_set_aside': {
    assignmentId: string;
    fromBatchId: string;
    toBatchId: string;
    quantity: number;
    value: number;
  };
  'breeding.spawn_recorded': {
    eventId: string;
    fryBatchId: string;
    pairId: string;
    kind: string;
    count: number;
  };
  'breeding.fry_stage_changed': { fryBatchId: string; stage: string; count: number };
  'breeding.fry_loss_recorded': { fryBatchId: string; quantity: number; countAfter: number };
  'breeding.cost_added': { fryBatchId: string; source: 'feed' | 'direct'; sourceId: string; amount: number };
  'breeding.cost_voided': { fryBatchId: string; costId: string; amount: number };
  'breeding.fry_released': {
    releaseId: string;
    fryBatchId: string;
    batchId: string;
    quantity: number;
    value: number;
    status: string;
  };
  'breeding.fry_batch_closed': { fryBatchId: string; headsWrittenOff: number; valueWrittenOff: number };
  /** AI proposals (ADR-010): created by an AI feature, decided by a person. */
  'ai.proposal_created': { proposalId: string; kind: string; number: string };
  'ai.proposal_confirmed': {
    proposalId: string;
    kind: string;
    resultType: string;
    resultId: string;
    edited: boolean;
  };
  'ai.proposal_rejected': { proposalId: string; kind: string };
  /** A knowledge document was added or changed; the worker embeds its new chunks. */
  'knowledge.document_changed': { documentId: string; version: number; scope: 'global' | 'business' };
  // Aquarium services (Milestone 11a, ADR-038). Values are minor units.
  'service.requested': { requestId: string; number: string; source: 'staff' | 'customer_app' };
  'service.quotation_sent': { quotationId: string; number: string; customerId: string; total: number };
  'service.quotation_decided': { quotationId: string; approved: boolean; method: string };
  'service.job_scheduled': { jobId: string; number: string; technicianIds: string[]; scheduledStart: string };
  'service.job_changed': { jobId: string; technicianIds: string[]; scheduledStart: string; status: string };
  'service.job_completed': { jobId: string; reportId: string; billId: string | null };
  'service.sync_issue_opened': { issueId: string; jobId: string; kind: string };
  'service.bill_charged': { billId: string; saleId: string; total: number };
  /**
   * An online order changed status (Milestone 11b, ADR-039). Written by the orders_changed trigger in
   * migration 0042, not by emitEvent; the worker emails the buyer.
   */
  'order.updated': {
    orderId: string;
    number: string;
    status: string;
    fulfilment: string;
    paymentStatus: string;
    email: string;
    name: string;
    shopName: string;
    slug: string;
    total: number;
    currency: string;
    reason: string | null;
  };
  /** A payment of an online order was refunded through the shop's PayMongo account. */
  'order.refunded': { orderId: string; refundId: string; amount: number };
  /**
   * A device alert opened (Milestone 12a, ADR-041): one event per person who handles alerts at the
   * tank's branch, written by app_device_alert_opened in migration 0046, not by emitEvent. The worker
   * emails them. Values are in the metric's canonical unit.
   */
  'device_alert.opened': {
    alertId: string;
    email: string;
    name: string;
    shopName: string;
    kind: 'threshold' | 'leak' | 'no_data';
    tankId: string | null;
    tankCode: string | null;
    deviceId: string | null;
    deviceName: string | null;
    metric: string | null;
    direction: 'low' | 'high' | null;
    value: number | null;
    rangeMin: number | null;
    rangeMax: number | null;
    confirmation: string;
    readings: number;
    unverifiedSensor: boolean;
    /** Switch-off commands the tank's leak rule sent (Milestone 12b; absent before migration 0048). */
    pumpsOff?: number;
  };
  /**
   * An automatic command was refused by the device, got no answer, or was never delivered (Milestone 12b,
   * ADR-042). Written by app_device_command_failed in migration 0048, one per person who handles alerts.
   */
  'device_command.failed': {
    commandId: string;
    alertId: string | null;
    email: string;
    name: string;
    shopName: string;
    tankCode: string | null;
    deviceId: string;
    deviceName: string;
    outputName: string | null;
    kind: string;
    status: 'rejected' | 'failed' | 'expired';
    reason: string | null;
  };
}

export type EventType = keyof EventPayloads;

export async function emitEvent<K extends EventType>(
  tx: Tx,
  tenantId: string | null,
  type: K,
  payload: EventPayloads[K],
): Promise<void> {
  await tx.insert(outboxEvents).values({ tenantId, type, payload });
}
