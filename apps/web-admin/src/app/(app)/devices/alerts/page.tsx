'use client';

import { ALERT_KINDS, ALERT_STATUSES, CONFIRMATIONS, type DeviceAlert } from '@abos/contracts';
import Link from 'next/link';
import { useState } from 'react';
import { MoreButton } from '@/components/services-common';
import { Alert, Badge, Card, EmptyState, Field, Loading, PageHeader, Select } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { alertHeadline, ALERT_TONES } from '@/lib/iot';
import { usePagedList } from '@/lib/services';

export default function DeviceAlertsPage() {
  const [status, setStatus] = useState<'active' | 'open' | 'acknowledged' | 'resolved' | ''>('active');
  const list = usePagedList<DeviceAlert>('device-alerts', '/device-alerts', { status });
  return (
    <>
      <PageHeader
        title="Device alerts"
        description="Opened only when confirmed: by consecutive readings, a second sensor, a recent water test, or a device going quiet. A cleared alert still waits for a person to resolve it with what was done."
      />
      <Card>
        <div className="mb-4 w-48">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="active">Needs attention</option>
              <option value="open">Open</option>
              <option value="acknowledged">Acknowledged</option>
              <option value="resolved">Resolved</option>
              <option value="">All</option>
            </Select>
          </Field>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : list.items.length === 0 ? (
          <EmptyState title={status === 'active' ? 'Nothing needs attention' : 'No alerts'} />
        ) : (
          <>
            <ul className="divide-y divide-line">
              {list.items.map((a) => (
                <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="text-sm">
                    <Link
                      href={`/devices/alerts/${a.id}`}
                      className="font-medium text-brand-700 hover:underline"
                    >
                      {alertHeadline(a)}
                    </Link>
                    <p className="text-ink-muted">
                      {ALERT_KINDS[a.kind]} · {CONFIRMATIONS[a.confirmation]} · opened{' '}
                      {formatDateTime(a.openedAt)}
                      {a.device && ` · ${a.device.name}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {a.clearedAt && a.status !== 'resolved' && <Badge tone="success">Cleared</Badge>}
                    {a.unverifiedSensor && <Badge tone="warn">Sensor not verified</Badge>}
                    <Badge tone={ALERT_TONES[a.status]}>{ALERT_STATUSES[a.status]}</Badge>
                  </div>
                </li>
              ))}
            </ul>
            <MoreButton
              hasMore={!!list.hasNextPage}
              busy={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            />
          </>
        )}
      </Card>
    </>
  );
}
