'use client';

import {
  type Feature,
  IMPORT_COLUMNS,
  IMPORT_KINDS,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  type ImportKind,
  type ImportResult,
  type Permission,
} from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { download, failureMessage, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { humanize } from '@/lib/format';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Who may import what; the API checks the same (permission and plan feature per kind). */
const KINDS: Record<
  ImportKind,
  { label: string; description: string; permission: Permission; feature: Feature }
> = {
  products: {
    label: 'Products',
    description:
      'Products and their variants, prices and barcodes. Rows with the same product name become variants.',
    permission: 'catalog.manage',
    feature: 'inventory',
  },
  opening_stock: {
    label: 'Opening stock',
    description: 'Quantities and costs on hand when you start using ABOS, per SKU and warehouse.',
    permission: 'inventory.adjust',
    feature: 'inventory',
  },
  suppliers: {
    label: 'Suppliers',
    description: 'Your supplier directory with contacts and payment terms.',
    permission: 'suppliers.manage',
    feature: 'procurement',
  },
  supplier_prices: {
    label: 'Supplier prices',
    description: 'What each supplier charges for your SKUs. Import suppliers and products first.',
    permission: 'suppliers.manage',
    feature: 'procurement',
  },
  customers: {
    label: 'Customers',
    description:
      'Your customer list with contacts and addresses. Opening points and account balances are optional; they need loyalty.manage and customers.credit.',
    permission: 'customers.manage',
    feature: 'crm',
  },
  species_listings: {
    label: 'Species listings',
    description:
      'The livestock you sell, one row per species and size. A scientific name that matches published species knowledge links the listing to it; otherwise give the group and it stays your own name.',
    permission: 'livestock.manage',
    feature: 'livestock.basic',
  },
};

/** Browsers often report CSV as text/plain or application/vnd.ms-excel; the extension decides. */
function contentTypeOf(file: File): string | null {
  const name = file.name.toLowerCase();
  if (name.endsWith('.xlsx')) return XLSX;
  if (name.endsWith('.csv')) return 'text/csv';
  return null;
}

export default function ImportPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Import />
    </Suspense>
  );
}

function Import() {
  const auth = useAuth();
  const qc = useQueryClient();
  const params = useSearchParams();
  const allowed = IMPORT_KINDS.filter((k) => auth.can(KINDS[k].permission) && auth.has(KINDS[k].feature));
  const asked = params.get('kind') as ImportKind | null;
  const [kind, setKind] = useState<ImportKind | ''>(
    asked && allowed.includes(asked) ? asked : (allowed[0] ?? ''),
  );
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [applied, setApplied] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileInput, setFileInput] = useState(0);

  const send = (mode: 'preview' | 'apply') => {
    if (!kind) throw new Error('Choose what to import.');
    if (!file) throw new Error('Choose a CSV or XLSX file.');
    const type = contentTypeOf(file);
    if (!type) throw new Error('Choose a .csv or .xlsx file.');
    if (file.size > IMPORT_MAX_BYTES) throw new Error('Files can be at most 2 MB.');
    return upload<ImportResult>(`/imports/${kind}`, file, { query: { mode }, contentType: type });
  };
  const check = useMutation({
    mutationFn: () => send('preview'),
    onSuccess: (r) => setPreview(r),
    onError: (e) => setError(failureMessage(e)),
  });
  const apply = useMutation({
    mutationFn: () => send('apply'),
    onSuccess: async (r) => {
      if (r.applied) {
        setApplied(r);
        setPreview(null);
        setFile(null);
        setFileInput((n) => n + 1);
        await qc.invalidateQueries();
      } else {
        // Something changed since the preview; show what is wrong now.
        setPreview(r);
      }
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const templateDownload = useMutation({
    mutationFn: (k: ImportKind) =>
      download(`/imports/${k}/template`, `abos-${k.replace(/_/g, '-')}-template.csv`),
    onError: (e) => setError(failureMessage(e)),
  });

  const reset = () => {
    setPreview(null);
    setApplied(null);
    setError(null);
  };

  return (
    <>
      <PageHeader
        title="Import from a spreadsheet"
        description="Bring in products, opening stock, suppliers, supplier prices, customers and species listings from CSV or Excel (XLSX). A file is checked in full first; importing writes every row or none."
      />
      {allowed.length === 0 || !kind ? (
        <EmptyState title="Nothing you can import">
          Importing needs the catalog, stock adjustment, supplier, customer or livestock management
          permission, and a plan with the matching module.
        </EmptyState>
      ) : (
        <div className="space-y-6">
          {error && <Alert>{error}</Alert>}
          {applied && (
            <Alert kind="success">
              Imported {applied.rows} rows:{' '}
              {Object.entries(applied.created)
                .map(([k, n]) => `${n} ${humanize(k)}`)
                .join(', ') || 'nothing new'}
              .
            </Alert>
          )}
          <Card
            title="1. What to import"
            actions={
              <Button
                variant="secondary"
                busy={templateDownload.isPending}
                onClick={() => {
                  setError(null);
                  templateDownload.mutate(kind);
                }}
              >
                <Download className="size-4" aria-hidden /> Download CSV template
              </Button>
            }
          >
            <div className="space-y-4">
              <Field label="Import" hint={KINDS[kind].description}>
                <Select
                  value={kind}
                  onChange={(e) => {
                    setKind(e.target.value as ImportKind);
                    reset();
                  }}
                  className="max-w-xs"
                >
                  {allowed.map((k) => (
                    <option key={k} value={k}>
                      {KINDS[k].label}
                    </option>
                  ))}
                </Select>
              </Field>
              <p className="text-sm text-ink-muted">
                The first row holds the column names below, in any order. Up to{' '}
                {IMPORT_MAX_ROWS.toLocaleString()} rows and 2 MB per file.
              </p>
              <Table head={['Column', 'Required', 'Description', 'Example']}>
                {IMPORT_COLUMNS[kind].map((c) => (
                  <tr key={c.name}>
                    <Td className="font-mono text-xs">{c.name}</Td>
                    <Td>
                      {c.required ? (
                        <Badge tone="brand">required</Badge>
                      ) : (
                        <span className="text-ink-faint">optional</span>
                      )}
                    </Td>
                    <Td className="text-sm">{c.description || '—'}</Td>
                    <Td className="font-mono text-xs">{c.example || '—'}</Td>
                  </tr>
                ))}
              </Table>
            </div>
          </Card>

          <Card title="2. Check the file">
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                reset();
                check.mutate();
              }}
            >
              <Field label="File (.csv or .xlsx)">
                <input
                  key={fileInput}
                  type="file"
                  accept={`.csv,.xlsx,text/csv,${XLSX}`}
                  onChange={(e) => {
                    setFile(e.target.files?.[0] ?? null);
                    reset();
                  }}
                  className="block text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm file:text-ink hover:file:bg-canvas"
                  required
                />
              </Field>
              <Button type="submit" variant="secondary" busy={check.isPending} disabled={!file}>
                <Upload className="size-4" aria-hidden /> Check file
              </Button>
            </form>
          </Card>

          {preview && (
            <Card title="3. Result of the check">
              {preview.errors.length > 0 ? (
                <div className="space-y-4">
                  <Alert>
                    {preview.errors.length} problem{preview.errors.length === 1 ? '' : 's'} in {preview.rows}{' '}
                    rows. Nothing was imported. Fix the file and check it again.
                  </Alert>
                  <Table head={['Row', 'Column', 'Problem']}>
                    {preview.errors.map((e, i) => (
                      <tr key={i}>
                        <Td>{e.row}</Td>
                        <Td className="font-mono text-xs">{e.column ?? '—'}</Td>
                        <Td>{e.message}</Td>
                      </tr>
                    ))}
                  </Table>
                </div>
              ) : preview.rows === 0 ? (
                <EmptyState title="The file has no data rows" />
              ) : (
                <div className="space-y-4">
                  <Alert kind="info">
                    All {preview.rows} rows are valid. Importing would create:{' '}
                    {Object.entries(preview.created)
                      .map(([k, n]) => `${n} ${humanize(k)}`)
                      .join(', ') || 'nothing new'}
                    .
                  </Alert>
                  <Button busy={apply.isPending} onClick={() => apply.mutate()}>
                    Import {preview.rows} rows
                  </Button>
                </div>
              )}
            </Card>
          )}
        </div>
      )}
    </>
  );
}
