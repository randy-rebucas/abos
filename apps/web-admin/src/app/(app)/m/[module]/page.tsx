'use client';

import { useParams } from 'next/navigation';
import { EmptyState, PageHeader } from '@/components/ui';
import { NAV } from '@/lib/nav';

/** Modules that are not built yet say so plainly; no sample data stands in for them. */
export default function UpcomingModulePage() {
  const { module } = useParams<{ module: string }>();
  const item = NAV.find((n) => n.href === `/m/${module}` && n.milestone !== undefined);
  if (!item) return <EmptyState title="Page not found" />;
  return (
    <>
      <PageHeader title={item.label} description={item.summary} />
      <EmptyState title={`${item.label} is not available yet`}>
        It is planned for milestone {item.milestone} of the roadmap.
      </EmptyState>
    </>
  );
}
