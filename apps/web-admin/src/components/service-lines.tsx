'use client';

import type { ServiceLine } from '@abos/contracts';
import { serviceLineAmount } from '@abos/contracts';
import { Trash2 } from 'lucide-react';
import { formatMoney, moneyInput, parseMoney, parseQty, qtyInput } from '@/lib/format';
import { Button, Input, Table, Td } from './ui';
import { VariantPicker, variantLabel } from './variant-picker';

/** A quotation, contract or bill line while it is edited. */
export interface LineDraft {
  key: string;
  variantId: string;
  sku: string;
  name: string;
  /** Empty: the catalog name. */
  description: string;
  quantity: string;
  /** Empty: the branch's catalog price. */
  unitPrice: string;
}

export function linesFromServer(lines: readonly ServiceLine[]): LineDraft[] {
  return lines.map((l) => ({
    key: l.id,
    variantId: l.variantId,
    sku: l.sku,
    name: l.description,
    description: l.description,
    quantity: qtyInput(l.quantity),
    unitPrice: moneyInput(l.unitPrice),
  }));
}

export interface LineInput {
  variantId: string;
  description: string | null;
  quantity: number;
  unitPrice: number | null;
}

/** The API's line input, or the first problem. */
export function linesToInput(lines: readonly LineDraft[]): { lines: LineInput[]; error: string | null } {
  const out: LineInput[] = [];
  for (const l of lines) {
    const quantity = parseQty(l.quantity);
    if (quantity === null || quantity <= 0)
      return { lines: [], error: `${l.sku}: enter a quantity above zero (up to 3 decimals).` };
    let unitPrice: number | null = null;
    if (l.unitPrice.trim()) {
      unitPrice = parseMoney(l.unitPrice);
      if (unitPrice === null) return { lines: [], error: `${l.sku}: enter a price such as 1500.00.` };
    }
    out.push({ variantId: l.variantId, description: l.description.trim() || null, quantity, unitPrice });
  }
  return { lines: out, error: null };
}

/**
 * Catalog lines, services and products, each with a quantity and an optional price (VAT included;
 * blank takes the branch's catalog price when saved).
 */
export function ServiceLinesEditor({
  lines,
  onChange,
  currency,
  max = 50,
}: {
  lines: LineDraft[];
  onChange: (lines: LineDraft[]) => void;
  currency?: string;
  max?: number;
}) {
  const update = (key: string, patch: Partial<LineDraft>) =>
    onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  return (
    <div className="space-y-3">
      {lines.length > 0 && (
        <Table head={['Item', 'Description', 'Quantity', 'Unit price', 'Amount', '']}>
          {lines.map((l) => {
            const q = parseQty(l.quantity);
            const p = l.unitPrice.trim() ? parseMoney(l.unitPrice) : null;
            return (
              <tr key={l.key}>
                <Td className="font-mono text-xs">{l.sku}</Td>
                <Td>
                  <Input
                    aria-label={`Description of ${l.sku}`}
                    placeholder={l.name}
                    value={l.description}
                    maxLength={200}
                    onChange={(e) => update(l.key, { description: e.target.value })}
                  />
                </Td>
                <Td className="w-28">
                  <Input
                    aria-label={`Quantity of ${l.sku}`}
                    inputMode="decimal"
                    value={l.quantity}
                    onChange={(e) => update(l.key, { quantity: e.target.value })}
                  />
                </Td>
                <Td className="w-36">
                  <Input
                    aria-label={`Unit price of ${l.sku}`}
                    inputMode="decimal"
                    placeholder="Catalog price"
                    value={l.unitPrice}
                    onChange={(e) => update(l.key, { unitPrice: e.target.value })}
                  />
                </Td>
                <Td className="text-right tabular-nums">
                  {q !== null && p !== null ? formatMoney(serviceLineAmount(q, p), currency) : '—'}
                </Td>
                <Td>
                  <Button
                    type="button"
                    variant="ghost"
                    className="px-2"
                    aria-label={`Remove ${l.sku}`}
                    onClick={() => onChange(lines.filter((x) => x.key !== l.key))}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </Td>
              </tr>
            );
          })}
        </Table>
      )}
      {lines.length < max && (
        <VariantPicker
          label="Add a service or product"
          kinds={['service', 'product']}
          onPick={(v) =>
            onChange([
              ...lines,
              {
                key: crypto.randomUUID(),
                variantId: v.variantId,
                sku: v.sku,
                name: variantLabel(v),
                description: '',
                quantity: '1',
                unitPrice: '',
              },
            ])
          }
        />
      )}
    </div>
  );
}

/** Lines as they were saved, read only. */
export function ServiceLinesTable({
  lines,
  total,
  currency,
}: {
  lines: readonly ServiceLine[];
  total: number;
  currency: string;
}) {
  return (
    <Table head={['Item', 'Description', 'Quantity', 'Unit price', 'Amount']}>
      {lines.map((l) => (
        <tr key={l.id}>
          <Td className="font-mono text-xs">
            {l.sku}
            {l.kind === 'service' && <span className="ml-1 font-sans text-ink-muted">service</span>}
          </Td>
          <Td>{l.description}</Td>
          <Td className="tabular-nums">{qtyInput(l.quantity)}</Td>
          <Td className="tabular-nums">{formatMoney(l.unitPrice, currency)}</Td>
          <Td className="text-right tabular-nums">{formatMoney(l.amount, currency)}</Td>
        </tr>
      ))}
      <tr>
        <Td className="font-medium">Total</Td>
        <Td>{''}</Td>
        <Td>{''}</Td>
        <Td>{''}</Td>
        <Td className="text-right font-semibold tabular-nums">{formatMoney(total, currency)}</Td>
      </tr>
    </Table>
  );
}
