'use client';

import {
  type BusinessAnswer,
  type BusinessToolResult,
  COMPATIBILITY_VERDICTS,
  CONSULTANT_SECTIONS,
  type ConsultantPlan,
  consultantCsv,
  formatFigure,
  STOCK_STATUSES,
  type StockStatus,
} from '@abos/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { usePosAccess } from '@/lib/pos';
import { savePosDraft } from '@/lib/pos-draft';
import { Alert, Badge, Button, Table, Td } from './ui';

/**
 * What the aquarium consultant and the business assistant answer (Milestone 9b, ADR-035). Every
 * price, total, stock status, compatibility verdict and report figure shown here was worked out by
 * ABOS, not by the model; the model's words are the cited statements.
 */

export type CiteFn = (ids: string[]) => ReactNode;

const STOCK_TONE: Record<StockStatus, 'success' | 'warn' | 'danger' | 'neutral'> = {
  in_stock: 'success',
  short: 'warn',
  out_of_stock: 'danger',
  service: 'neutral',
};

const VERDICT_TONE = {
  compatible: 'success',
  conditionally_compatible: 'info',
  not_recommended: 'error',
  insufficient_information: 'info',
} as const;

function Heading({ children }: { children: ReactNode }) {
  return <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">{children}</p>;
}

function Statements({
  title,
  items,
  cite,
}: {
  title: string;
  items: { text: string; sources: string[] }[];
  cite: CiteFn;
}) {
  if (items.length === 0) return null;
  return (
    <div>
      <Heading>{title}</Heading>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
        {items.map((s, i) => (
          <li key={i}>
            {s.text}
            {cite(s.sources)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <Heading>{title}</Heading>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
        {items.map((m, i) => (
          <li key={i}>{m}</li>
        ))}
      </ul>
    </div>
  );
}

function Notices({ notices }: { notices: string[] }) {
  if (notices.length === 0) return null;
  return (
    <ul className="space-y-1 text-xs text-ink-muted">
      {notices.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

/** The rules' verdict on the plan's livestock, with the checks' own messages. */
export function PlanCompatibility({ plan }: { plan: ConsultantPlan }) {
  const c = plan.compatibility;
  if (!c) return null;
  return (
    <Alert kind={VERDICT_TONE[c.verdict]}>
      <span className="font-medium">Compatibility: {COMPATIBILITY_VERDICTS[c.verdict]}.</span>{' '}
      <span>Checked by the compatibility rules on published species knowledge, not by the AI.</span>
      {c.conflicts.length + c.cautions.length + c.unknown.length > 0 && (
        <ul className="mt-1 list-disc pl-5">
          {c.conflicts.map((m) => (
            <li key={`x${m}`}>Conflict: {m}</li>
          ))}
          {c.cautions.map((m) => (
            <li key={`c${m}`}>Condition: {m}</li>
          ))}
          {c.unknown.map((m) => (
            <li key={`u${m}`}>Not known: {m}</li>
          ))}
        </ul>
      )}
    </Alert>
  );
}

/** The shopping list with totals, by section. */
export function PlanTable({ plan, cite }: { plan: ConsultantPlan; cite?: CiteFn }) {
  const money = (v: number) => formatMoney(v, plan.currency);
  return (
    <div className="space-y-2">
      <Table head={['Item', 'Qty', 'Unit price', 'Amount', 'Stock', 'Why']}>
        {plan.totals.bySection.map((s) => (
          <SectionRows
            key={s.section}
            plan={plan}
            section={s.section}
            amount={s.amount}
            money={money}
            cite={cite}
          />
        ))}
        <tr className="font-medium">
          <Td>Total</Td>
          <Td>{''}</Td>
          <Td>{''}</Td>
          <Td className="whitespace-nowrap">{money(plan.totals.total)}</Td>
          <Td>{''}</Td>
          <Td>{''}</Td>
        </tr>
      </Table>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {plan.totals.notInStock > 0 && (
          <span className="text-ink-muted">
            Not in stock in the quantity planned: {money(plan.totals.notInStock)}
          </span>
        )}
        {plan.budget && (
          <span className={plan.budget.difference < 0 ? 'text-danger' : 'text-ink-muted'}>
            Budget {money(plan.budget.stated)}:{' '}
            {plan.budget.difference < 0
              ? `${money(-plan.budget.difference)} over`
              : `${money(plan.budget.difference)} left`}
          </span>
        )}
      </div>
    </div>
  );
}

function SectionRows({
  plan,
  section,
  amount,
  money,
  cite,
}: {
  plan: ConsultantPlan;
  section: ConsultantPlan['lines'][number]['section'];
  amount: number;
  money: (v: number) => string;
  cite?: CiteFn;
}) {
  const lines = plan.lines.filter((l) => l.section === section);
  return (
    <>
      <tr className="bg-canvas">
        <Td className="text-xs font-medium uppercase tracking-wide text-ink-muted">
          {CONSULTANT_SECTIONS[section]}
        </Td>
        <Td>{''}</Td>
        <Td>{''}</Td>
        <Td className="whitespace-nowrap text-xs text-ink-muted">{money(amount)}</Td>
        <Td>{''}</Td>
        <Td>{''}</Td>
      </tr>
      {lines.map((l) => (
        <tr key={l.source}>
          <Td>
            {l.listingId ? (
              <Link
                href={`/livestock/listings/${l.listingId}`}
                className="font-medium text-brand-700 hover:underline"
              >
                {l.name}
              </Link>
            ) : (
              <span className="font-medium">{l.name}</span>
            )}
            <span className="block font-mono text-xs text-ink-muted">{l.sku}</span>
          </Td>
          <Td>{l.quantity}</Td>
          <Td className="whitespace-nowrap">{money(l.unitPrice)}</Td>
          <Td className="whitespace-nowrap">{money(l.amount)}</Td>
          <Td>
            <Badge tone={STOCK_TONE[l.stock]}>{STOCK_STATUSES[l.stock]}</Badge>
            {l.onHand !== null && l.stock !== 'service' && (
              <span className="block text-xs text-ink-muted">{l.onHand} available</span>
            )}
          </Td>
          <Td className="text-ink-muted">
            {l.reason}
            {cite?.([l.source])}
          </Td>
        </tr>
      ))}
    </>
  );
}

/** Print, CSV and "Load into POS": nothing is written; the cashier reviews the cart. */
function PlanActions({
  plan,
  conversationId,
  messageId,
}: {
  plan: ConsultantPlan;
  conversationId: string;
  messageId: string;
}) {
  const router = useRouter();
  const tenantId = useAuth().tenant?.tenant.id;
  const pos = usePosAccess();
  if (plan.lines.length === 0) return null;
  const download = () => {
    const blob = new Blob([consultantCsv(plan)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aquarium-plan-${plan.pricedAt.slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const toPos = () => {
    if (!tenantId) return;
    savePosDraft(tenantId, {
      label: 'the aquarium plan',
      lines: plan.lines.map((l) => ({
        code: l.sku,
        variantId: l.variantId,
        listingId: l.listingId,
        name: l.name,
        quantity: l.quantity,
      })),
    });
    router.push('/pos/sell');
  };
  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <a href={`/ai/plan/${conversationId}/${messageId}`} target="_blank" rel="noreferrer">
        <Button variant="secondary">Print plan</Button>
      </a>
      <Button variant="secondary" onClick={download}>
        Download CSV
      </Button>
      {pos.sell && (
        <Button
          onClick={toPos}
          title="Opens the till with these items in the cart; the cashier checks them before taking payment"
        >
          Load into POS
        </Button>
      )}
      <span className="text-xs text-ink-muted">Prices as of {formatDateTime(plan.pricedAt)}.</span>
    </div>
  );
}

export function ConsultantView({
  plan,
  cite,
  conversationId,
  messageId,
  actions = true,
}: {
  plan: ConsultantPlan;
  cite: CiteFn;
  conversationId: string;
  messageId: string;
  /** False on the printed plan. */
  actions?: boolean;
}) {
  return (
    <div className="space-y-4">
      <PlanCompatibility plan={plan} />
      {plan.summary && <p className="text-sm">{plan.summary}</p>}
      {plan.tank && (
        <p className="text-sm text-ink-muted">
          Planned tank: {plan.tank.waterType}
          {plan.tank.volumeLiters ? `, ${plan.tank.volumeLiters} L` : ''}
        </p>
      )}
      <Statements title="Setup" items={plan.setup} cite={cite} />
      {plan.lines.length > 0 && (
        <div className="space-y-2">
          <Heading>Shopping list</Heading>
          <PlanTable plan={plan} cite={cite} />
        </div>
      )}
      <Statements title="Maintenance" items={plan.maintenance} cite={cite} />
      <List title="Not in the catalog or published knowledge" items={plan.missingKnowledge} />
      <Notices notices={plan.notices} />
      {actions ? (
        <PlanActions plan={plan} conversationId={conversationId} messageId={messageId} />
      ) : (
        <p className="text-xs text-ink-muted">
          Prices as of {formatDateTime(plan.pricedAt)}; check them at the till.
        </p>
      )}
    </div>
  );
}

/** One report result as a table, with its headline figures and a link to the full report. */
function ResultTable({ r, anchor }: { r: BusinessToolResult; anchor: string }) {
  const fmt = (v: string | number | null, format: BusinessToolResult['columns'][number]['format']) =>
    formatFigure(v, format, r.currency);
  return (
    <div id={`${anchor}-${r.id}`} className="space-y-2 rounded-md border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-brand-700">{r.id}</span>
        <span className="font-medium">{r.title}</span>
        <span className="text-xs text-ink-muted">{r.scope}</span>
        <Link href={r.href} className="ml-auto text-xs text-brand-700 hover:underline">
          Open the report
        </Link>
      </div>
      {r.facts.length > 0 && (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {r.facts.map((f) => (
            <div key={f.label}>
              <dt className="text-xs text-ink-muted">{f.label}</dt>
              <dd className="font-medium">{fmt(f.value, f.format)}</dd>
            </div>
          ))}
        </dl>
      )}
      {r.rows.length > 0 ? (
        <Table head={r.columns.map((c) => c.label)}>
          {r.rows.map((row, i) => (
            <tr key={i}>
              {r.columns.map((c) => (
                <Td key={c.key} className={c.format === 'text' ? '' : 'whitespace-nowrap'}>
                  {fmt(row[c.key] ?? null, c.format)}
                </Td>
              ))}
            </tr>
          ))}
        </Table>
      ) : (
        r.columns.length > 0 && <p className="text-sm text-ink-muted">No rows for this period.</p>
      )}
      {r.truncated && (
        <p className="text-xs text-ink-muted">
          Only the first {r.rows.length} rows are shown; the report has them all.
        </p>
      )}
      {r.note && <p className="text-xs text-ink-muted">{r.note}</p>}
    </div>
  );
}

export function BusinessView({ a, cite, anchor }: { a: BusinessAnswer; cite: CiteFn; anchor: string }) {
  return (
    <div className="space-y-4">
      {a.statements.length > 0 && (
        <ul className="space-y-2 text-sm">
          {a.statements.map((s, i) => (
            <li key={i}>
              {s.text}
              {cite(s.sources)}
            </li>
          ))}
        </ul>
      )}
      <List title="Not answered by the reports" items={a.missing} />
      {a.results.map((r) => (
        <ResultTable key={r.id} r={r} anchor={anchor} />
      ))}
      <Notices notices={a.notices} />
    </div>
  );
}
