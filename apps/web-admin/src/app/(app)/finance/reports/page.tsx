'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { Badge, PageHeader } from '@/components/ui';
import { REPORTS, useReportsAccess } from '@/lib/reports';

/** The finance reports the member may open, with one line on each. */
export default function ReportsIndexPage() {
  const access = useReportsAccess();
  const reports = REPORTS.filter((r) => (r.sales ? access.sales : access.statements));
  return (
    <>
      <PageHeader
        title="Reports"
        description="Read-only reports from the books and the POS. Each one downloads as CSV and prints (or saves as PDF) from the browser."
      />
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {reports.map((r) => (
          <li key={r.key}>
            <Link
              href={`/finance/reports/${r.key}`}
              className="flex items-center gap-4 px-5 py-4 hover:bg-canvas"
            >
              <div className="flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium text-brand-700">
                  {r.title}
                  {r.advanced && (
                    <Badge tone={access.advanced ? 'neutral' : 'warn'}>
                      {access.advanced ? 'Advanced' : 'Professional plan and up'}
                    </Badge>
                  )}
                </p>
                <p className="mt-0.5 text-sm text-ink-muted">{r.description}</p>
              </div>
              <ChevronRight className="size-4 text-ink-faint" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
