'use client';

import { SPECIES_GROUPS, type Species } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { SpeciesFactsTable } from '@/components/species-facts';
import { Alert, BackLink, Badge, Card, Facts, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate } from '@/lib/format';

export default function SpeciesDetailPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const doc = useQuery({
    queryKey: ['species-detail', tenantId, id],
    queryFn: () => api<Species>(`/species/${id}`),
  });
  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const s = doc.data;
  return (
    <>
      <BackLink href="/species">Species knowledge</BackLink>
      <PageHeader
        title={s.scientificName}
        description={s.commonNames.join(', ') || undefined}
        actions={s.archived ? <Badge tone="neutral">archived</Badge> : undefined}
      />
      <div className="space-y-6">
        {s.archived && (
          <Alert kind="info">
            ABOS has withdrawn this species from new listings. Existing listings keep their link.
          </Alert>
        )}
        <Card>
          <Facts
            items={[
              ['Group', SPECIES_GROUPS[s.group]],
              ['Version', s.version],
              ['Published', formatDate(s.publishedAt)],
            ]}
          />
        </Card>
        <Card
          title="Facts"
          description="Each fact shows the source it comes from. A fact that is not recorded is unknown to ABOS; check another reliable source."
        >
          <SpeciesFactsTable fields={s} citations={s.citations} />
        </Card>
      </div>
    </>
  );
}
