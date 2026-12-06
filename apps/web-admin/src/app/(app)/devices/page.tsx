'use client';

import { DEVICE_KINDS, DEVICE_STATUSES, type DeviceSummary } from '@abos/contracts';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { MoreButton } from '@/components/services-common';
import { DeviceState } from '@/components/device-state';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useIotAccess } from '@/lib/iot';
import { usePagedList } from '@/lib/services';

export default function DevicesPage() {
  const access = useIotAccess();
  const [status, setStatus] = useState<'' | 'active' | 'disabled' | 'retired'>('active');
  const [q, setQ] = useState('');
  const list = usePagedList<DeviceSummary>('devices', '/devices', { status, q: q.trim() });

  return (
    <>
      <PageHeader
        title="Devices"
        description="Sensors and controllers that send readings for your tanks. Alerts need confirmation: consecutive readings, a second sensor or a person's water test, never one reading."
        actions={
          access.manage && (
            <Link href="/devices/new">
              <Button>
                <Plus className="size-4" aria-hidden /> Register a device
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 flex flex-wrap gap-3">
          <div className="w-48">
            <Field label="Status">
              <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
                <option value="active">Active</option>
                <option value="disabled">Disabled</option>
                <option value="retired">Retired</option>
                <option value="">All</option>
              </Select>
            </Field>
          </div>
          <div className="w-64">
            <Field label="Search">
              <Input value={q} placeholder="Name or serial number" onChange={(e) => setQ(e.target.value)} />
            </Field>
          </div>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : list.items.length === 0 ? (
          <EmptyState title="No devices">
            {access.manage
              ? 'Register a device to get its credential and connection details.'
              : 'Ask someone who manages devices to register one.'}
          </EmptyState>
        ) : (
          <>
            <Table head={['Device', 'Tank', 'Connection', 'Last reading', 'Alerts', 'Status']}>
              {list.items.map((d) => (
                <tr key={d.id}>
                  <Td>
                    <Link href={`/devices/${d.id}`} className="font-medium text-brand-700 hover:underline">
                      {d.name}
                    </Link>
                    <p className="text-xs text-ink-muted">{DEVICE_KINDS[d.kind]}</p>
                  </Td>
                  <Td>
                    {d.tank ? (
                      <Link href={`/tanks/${d.tank.id}`} className="hover:underline">
                        {d.tank.code} <span className="text-ink-muted">{d.tank.name}</span>
                      </Link>
                    ) : (
                      <span className="text-ink-muted">Not placed</span>
                    )}
                  </Td>
                  <Td>
                    <DeviceState device={d} />
                  </Td>
                  <Td>{d.lastSeenAt ? formatDateTime(d.lastSeenAt) : '—'}</Td>
                  <Td>
                    {d.openAlerts > 0 ? (
                      <Badge tone="danger">{d.openAlerts} open</Badge>
                    ) : (
                      <span className="text-ink-muted">None</span>
                    )}
                  </Td>
                  <Td>
                    <StatusBadge status={d.status} label={DEVICE_STATUSES[d.status]} />
                  </Td>
                </tr>
              ))}
            </Table>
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
