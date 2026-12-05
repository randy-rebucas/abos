'use client';

import type { Receipt } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { receiptPath, ReceiptView } from '@/components/receipt';
import { Alert, Button, Loading } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { loadPrinterPrefs } from '@/lib/pos';

/** Only the receipt, sized for thermal paper; opens the print dialog once it has loaded. */
export default function PrintReceiptPage() {
  const { kind, id } = useParams<{ kind: string; id: string }>();
  const auth = useAuth();
  const router = useRouter();
  const [paper, setPaper] = useState<58 | 80>(80);
  const printed = useRef(false);
  const valid = kind === 'sale' || kind === 'return';
  const ready = auth.status === 'signed_in' && !!auth.tenant;

  useEffect(() => setPaper(loadPrinterPrefs().paper), []);
  useEffect(() => {
    if (auth.status === 'signed_out')
      router.replace(`/sign-in?next=${encodeURIComponent(`/pos/print/${kind}/${id}`)}`);
  }, [auth.status, kind, id, router]);

  const receipt = useQuery({
    queryKey: ['receipt', auth.tenant?.tenant.id, kind, id],
    queryFn: () => api<Receipt>(receiptPath(kind as 'sale' | 'return', id)),
    enabled: ready && valid,
  });

  useEffect(() => {
    if (!receipt.data || printed.current) return;
    printed.current = true;
    const t = setTimeout(() => window.print(), 100);
    return () => clearTimeout(t);
  }, [receipt.data]);

  if (!valid) return <Alert>Unknown receipt kind.</Alert>;
  if (!ready || receipt.isLoading) return <Loading />;
  if (receipt.isError || !receipt.data) return <Alert>{errorMessage(receipt.error)}</Alert>;
  return (
    <main className="flex flex-col items-center gap-4 py-6 print:block print:p-0">
      <style>{`@media print { @page { size: ${paper}mm auto; margin: 0; } html, body { background: none !important; } }`}</style>
      <div className="flex gap-2 print:hidden">
        <Button onClick={() => window.print()}>Print</Button>
        <Button variant="secondary" onClick={() => window.close()}>
          Close
        </Button>
        <label className="flex items-center gap-2 text-sm text-ink-muted">
          Paper
          <select
            value={paper}
            onChange={(e) => setPaper(e.target.value === '58' ? 58 : 80)}
            className="rounded-md border border-line bg-surface px-2 py-1"
          >
            <option value={58}>58 mm</option>
            <option value={80}>80 mm</option>
          </select>
        </label>
      </div>
      <div className="border border-line shadow-sm print:border-0 print:shadow-none">
        <ReceiptView receipt={receipt.data} paper={paper} />
      </div>
    </main>
  );
}
