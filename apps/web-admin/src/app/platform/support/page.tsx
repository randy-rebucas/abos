'use client';

import type { SupportAccess } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';

const isLive = (g: SupportAccess) => !g.revokedAt && new Date(g.expiresAt).getTime() > Date.now();

export default function SupportAccessPage() {
  const auth = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const grants = useQuery({
    queryKey: ['platform-support'],
    queryFn: () => api<{ items: SupportAccess[] }>('/platform/support-access', { tenant: false }),
  });
  const [error, setError] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) =>
      api<SupportAccess>(`/platform/support-access/${id}/revoke`, { method: 'POST', tenant: false }),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ['platform-support'] });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <>
      <PageHeader
        title="Support access"
        description="Your read-only access to businesses. Grant it from a tenant's page; it ends on its own after at most 4 hours."
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        <Card>
          {grants.isLoading ? (
            <Loading />
          ) : grants.isError ? (
            <Alert>{errorMessage(grants.error)}</Alert>
          ) : !grants.data?.items.length ? (
            <EmptyState title="No support access yet" />
          ) : (
            <Table head={['Business', 'Reason', 'Granted', 'Until', '']}>
              {grants.data.items.map((g) => {
                const live = isLive(g);
                return (
                  <tr key={g.id}>
                    <Td>
                      <Link
                        href={`/platform/tenants/${g.tenantId}`}
                        className="font-medium text-brand-700 hover:underline"
                      >
                        {g.tenantName}
                      </Link>
                      {g.staff.id !== auth.me?.user.id && (
                        <div className="text-xs text-ink-muted">{g.staff.name}</div>
                      )}
                    </Td>
                    <Td className="text-ink-muted">{g.reason}</Td>
                    <Td className="whitespace-nowrap">{formatDateTime(g.createdAt)}</Td>
                    <Td className="whitespace-nowrap">
                      {live ? (
                        formatDateTime(g.expiresAt)
                      ) : (
                        <Badge tone="neutral">{g.revokedAt ? 'revoked' : 'ended'}</Badge>
                      )}
                    </Td>
                    <Td className="text-right">
                      {live && g.staff.id === auth.me?.user.id && (
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="secondary"
                            onClick={async () => {
                              await auth.selectTenant(g.tenantId);
                              router.push('/dashboard');
                            }}
                          >
                            Open
                          </Button>
                          <Button variant="ghost" onClick={() => revoke.mutate(g.id)}>
                            End now
                          </Button>
                        </div>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
