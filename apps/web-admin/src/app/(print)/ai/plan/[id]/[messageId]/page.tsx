'use client';

import type { Conversation } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { ConsultantView } from '@/components/assistant-plans';
import { Alert, Button, Loading } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/**
 * One aquarium plan from the consultant (Milestone 9b), on A4 for the customer; opens the print
 * dialog once it has loaded. Source markers print as plain text.
 */
export default function PrintPlanPage() {
  const { id, messageId } = useParams<{ id: string; messageId: string }>();
  const auth = useAuth();
  const router = useRouter();
  const printed = useRef(false);
  const ready = auth.status === 'signed_in' && !!auth.tenant;

  useEffect(() => {
    if (auth.status === 'signed_out')
      router.replace(`/sign-in?next=${encodeURIComponent(`/ai/plan/${id}/${messageId}`)}`);
  }, [auth.status, id, messageId, router]);

  const doc = useQuery({
    queryKey: ['assistant-thread', auth.tenant?.tenant.id, id],
    queryFn: () => api<Conversation>(`/assistant/conversations/${id}`),
    enabled: ready,
  });
  const message = doc.data?.messages.find((m) => m.id === messageId);
  const plan = message?.answer?.kind === 'consultant' ? message.answer : null;

  useEffect(() => {
    if (!plan || printed.current) return;
    printed.current = true;
    const t = setTimeout(() => window.print(), 100);
    return () => clearTimeout(t);
  }, [plan]);

  if (!ready || doc.isLoading) return <Loading />;
  if (doc.isError) return <Alert>{errorMessage(doc.error)}</Alert>;
  if (!plan) return <Alert>This message is not an aquarium plan.</Alert>;
  return (
    <main className="mx-auto max-w-4xl space-y-4 p-6 print:max-w-none print:p-0">
      <style>
        {'@media print { @page { size: A4; margin: 14mm; } html, body { background: none !important; } }'}
      </style>
      <div className="flex gap-2 print:hidden">
        <Button onClick={() => window.print()}>Print</Button>
        <Button variant="secondary" onClick={() => window.close()}>
          Close
        </Button>
      </div>
      <header>
        <h1 className="text-lg font-semibold">Aquarium plan · {auth.tenant?.tenant.name}</h1>
        <p className="text-sm text-ink-muted">{doc.data!.title}</p>
      </header>
      <ConsultantView
        plan={plan}
        cite={(ids) => <span className="ml-1 font-mono text-[11px] text-ink-muted">[{ids.join(', ')}]</span>}
        conversationId={id}
        messageId={messageId}
        actions={false}
      />
    </main>
  );
}
