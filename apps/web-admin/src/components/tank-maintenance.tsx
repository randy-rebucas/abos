'use client';

import {
  MAINTENANCE_TASKS,
  type MaintenanceLog,
  type MaintenanceSchedule,
  type MaintenanceTask,
  type Tank,
  type TestMethod,
} from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { DUE_LABELS, DUE_TONES, localToIso, useCareAccess } from '@/lib/care';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, todayIso } from '@/lib/format';
import { parseWhole } from '@/lib/livestock';
import { FormShell } from './customer-form';
import { ReasonAction } from './reason-action';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Input,
  Loading,
  Select,
  Table,
  Td,
  Textarea,
} from './ui';
import { parseValues, type ValueDraft, WaterValuesInput } from './water-values';

/** Invalidates maintenance lists, the overview and (readings) water. */
export function useRefreshMaintenance() {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  return () => {
    for (const key of [
      'maintenance-schedules',
      'maintenance-due',
      'tank-maintenance',
      'care-overview',
      'tank-water',
      'water-tests',
    ])
      void qc.invalidateQueries({ queryKey: [key, tenantId] });
  };
}

export function DueBadge({ schedule: s }: { schedule: MaintenanceSchedule }) {
  if (!s.active) return <Badge tone="neutral">Paused</Badge>;
  return <Badge tone={DUE_TONES[s.dueState]}>{DUE_LABELS[s.dueState]}</Badge>;
}

/** A tank's maintenance: schedules, recording work done, and the history. */
export function TankMaintenanceSection({ tank }: { tank: Tank }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useCareAccess();
  const refresh = useRefreshMaintenance();
  const [recording, setRecording] = useState<{ schedule: MaintenanceSchedule | null } | null>(null);
  const [planning, setPlanning] = useState(false);
  const [editing, setEditing] = useState<MaintenanceSchedule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const schedules = useQuery({
    queryKey: ['maintenance-schedules', tenantId, tank.id],
    queryFn: () => api<{ items: MaintenanceSchedule[] }>(`/tanks/${tank.id}/maintenance-schedules`),
  });
  const toggle = useMutation({
    mutationFn: (s: MaintenanceSchedule) =>
      api<MaintenanceSchedule>(`/maintenance-schedules/${s.id}`, {
        method: 'PATCH',
        body: { active: !s.active },
      }),
    onSuccess: (s) => {
      setError(null);
      setNotice(`${s.title} ${s.active ? 'resumed' : 'paused'}.`);
      refresh();
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });
  const active = tank.status === 'active';
  const items = schedules.data?.items ?? [];

  return (
    <>
      <Card
        title="Maintenance schedule"
        description="Recurring tasks. Marking one done moves its next due date on by its interval."
        actions={
          <div className="flex gap-2">
            {access.maintain && active && !recording && (
              <Button
                variant="secondary"
                onClick={() => {
                  setNotice(null);
                  setRecording({ schedule: null });
                }}
              >
                Record maintenance
              </Button>
            )}
            {access.manageTanks && active && !planning && (
              <Button
                variant="secondary"
                onClick={() => {
                  setNotice(null);
                  setPlanning(true);
                }}
              >
                <Plus className="size-4" aria-hidden /> Plan a task
              </Button>
            )}
          </div>
        }
      >
        <div className="space-y-4">
          {error && <Alert>{error}</Alert>}
          {notice && <Alert kind="success">{notice}</Alert>}
          {planning && (
            <ScheduleForm
              tank={tank}
              schedule={null}
              onDone={(m) => {
                setPlanning(false);
                if (m) setNotice(m);
              }}
            />
          )}
          {editing && (
            <ScheduleForm
              key={editing.id}
              tank={tank}
              schedule={editing}
              onDone={(m) => {
                setEditing(null);
                if (m) setNotice(m);
              }}
            />
          )}
          {schedules.isError ? (
            <Alert>{errorMessage(schedules.error)}</Alert>
          ) : schedules.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No maintenance planned">
              {access.manageTanks ? 'Plan recurring tasks such as water changes.' : undefined}
            </EmptyState>
          ) : (
            <Table head={['Task', 'Every', 'Next due', 'Last done', 'State', '']}>
              {items.map((s) => (
                <tr key={s.id}>
                  <Td className="font-medium">
                    {s.title}
                    {s.title !== MAINTENANCE_TASKS[s.task] && (
                      <div className="text-xs font-normal text-ink-muted">{MAINTENANCE_TASKS[s.task]}</div>
                    )}
                    {s.notes && <div className="text-xs font-normal text-ink-muted">{s.notes}</div>}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {s.intervalDays} day{s.intervalDays === 1 ? '' : 's'}
                  </Td>
                  <Td className="whitespace-nowrap">{formatDate(s.nextDueOn)}</Td>
                  <Td className="whitespace-nowrap">{formatDate(s.lastDoneOn)}</Td>
                  <Td>
                    <DueBadge schedule={s} />
                  </Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      {access.maintain && active && s.active && (
                        <Button
                          variant="secondary"
                          onClick={() => {
                            setNotice(null);
                            setRecording({ schedule: s });
                          }}
                        >
                          Mark done
                        </Button>
                      )}
                      {access.manageTanks && (
                        <>
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setNotice(null);
                              setEditing(s);
                            }}
                          >
                            Edit
                          </Button>
                          <Button
                            variant="ghost"
                            busy={toggle.isPending && toggle.variables?.id === s.id}
                            onClick={() => toggle.mutate(s)}
                          >
                            {s.active ? 'Pause' : 'Resume'}
                          </Button>
                        </>
                      )}
                    </div>
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      </Card>
      {recording && (
        <RecordMaintenanceForm
          key={recording.schedule?.id ?? 'free'}
          tank={tank}
          schedule={recording.schedule}
          onDone={(m) => {
            setRecording(null);
            if (m) setNotice(m);
          }}
        />
      )}
      <MaintenanceHistory tank={tank} />
    </>
  );
}

function ScheduleForm({
  tank,
  schedule,
  onDone,
}: {
  tank: Tank;
  schedule: MaintenanceSchedule | null;
  onDone: (message: string | null) => void;
}) {
  const refresh = useRefreshMaintenance();
  const [task, setTask] = useState<MaintenanceTask>(schedule?.task ?? 'water_change');
  const [title, setTitle] = useState(schedule?.title ?? '');
  const [intervalText, setIntervalText] = useState(schedule ? String(schedule.intervalDays) : '7');
  const [nextDueOn, setNextDueOn] = useState(schedule?.nextDueOn ?? todayIso());
  const [notes, setNotes] = useState(schedule?.notes ?? '');
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const days = parseWhole(intervalText, 'Interval');
      if (days === null || days < 1 || days > 365) throw new Error('Interval: enter 1 to 365 days.');
      if (schedule)
        return api<MaintenanceSchedule>(`/maintenance-schedules/${schedule.id}`, {
          method: 'PATCH',
          body: {
            title: title.trim() || schedule.title,
            intervalDays: days,
            nextDueOn,
            notes: notes.trim() || null,
          },
        });
      return api<MaintenanceSchedule>(`/tanks/${tank.id}/maintenance-schedules`, {
        method: 'POST',
        body: {
          task,
          title: title.trim() || undefined,
          intervalDays: days,
          nextDueOn: nextDueOn || undefined,
          notes: notes.trim() || null,
        },
      });
    },
    onSuccess: (s) => {
      refresh();
      onDone(schedule ? `${s.title} saved.` : `${s.title} planned every ${s.intervalDays} days.`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  return (
    <FormShell
      className="space-y-4 rounded-md border border-line p-4"
      onSubmit={() => {
        setError(null);
        save.mutate();
      }}
    >
      <p className="text-sm font-medium">{schedule ? `Edit ${schedule.title}` : 'Plan a recurring task'}</p>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Task">
          <Select
            value={task}
            onChange={(e) => setTask(e.target.value as MaintenanceTask)}
            disabled={!!schedule}
          >
            {Object.entries(MAINTENANCE_TASKS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Title" hint={schedule ? undefined : "Optional: defaults to the task's name."}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
        </Field>
        <Field label="Every (days)">
          <Input
            value={intervalText}
            onChange={(e) => setIntervalText(e.target.value)}
            inputMode="numeric"
            required
          />
        </Field>
        <Field label="Next due">
          <Input type="date" value={nextDueOn} onChange={(e) => setNextDueOn(e.target.value)} required />
        </Field>
        <div className="sm:col-span-2 lg:col-span-4">
          <Field label="Notes (optional)">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={2} />
          </Field>
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" busy={save.isPending}>
          {schedule ? 'Save' : 'Plan task'}
        </Button>
        <Button type="button" variant="ghost" onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </FormShell>
  );
}

function RecordMaintenanceForm({
  tank,
  schedule,
  onDone,
}: {
  tank: Tank;
  schedule: MaintenanceSchedule | null;
  onDone: (message: string | null) => void;
}) {
  const refresh = useRefreshMaintenance();
  const [task, setTask] = useState<MaintenanceTask>(schedule?.task ?? 'water_change');
  const [performedAt, setPerformedAt] = useState('');
  const [percent, setPercent] = useState('');
  const [notes, setNotes] = useState('');
  const [withReadings, setWithReadings] = useState(false);
  const [method, setMethod] = useState<TestMethod>('liquid_kit');
  const [values, setValues] = useState<ValueDraft>({});
  const [error, setError] = useState<string | null>(null);

  const record = useMutation({
    mutationFn: () => {
      let waterChangePercent: number | undefined;
      if (task === 'water_change' && percent.trim()) {
        const p = parseWhole(percent, 'Water changed');
        if (p === null || p < 1 || p > 100) throw new Error('Water changed: enter 1 to 100 percent.');
        waterChangePercent = p;
      }
      let waterTest: { method: TestMethod; values: ReturnType<typeof parseValues> } | undefined;
      if (withReadings) {
        const list = parseValues(values);
        if (list.length === 0) throw new Error('Enter at least one reading, or untick "Readings taken".');
        waterTest = { method, values: list };
      }
      return api<MaintenanceLog>(`/tanks/${tank.id}/maintenance`, {
        method: 'POST',
        body: {
          task,
          scheduleId: schedule?.id,
          performedAt: localToIso(performedAt),
          waterChangePercent,
          notes: notes.trim() || null,
          waterTest,
        },
      });
    },
    onSuccess: (l) => {
      refresh();
      onDone(`${MAINTENANCE_TASKS[l.task]} recorded.`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  return (
    <Card title={schedule ? `Mark done: ${schedule.title}` : 'Record maintenance'}>
      <FormShell
        onSubmit={() => {
          setError(null);
          record.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Task">
            <Select
              value={task}
              onChange={(e) => setTask(e.target.value as MaintenanceTask)}
              disabled={!!schedule}
            >
              {Object.entries(MAINTENANCE_TASKS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Done at" hint="Leave empty for now.">
            <Input
              type="datetime-local"
              value={performedAt}
              onChange={(e) => setPerformedAt(e.target.value)}
            />
          </Field>
          {task === 'water_change' && (
            <Field label="Water changed (%)" hint="Optional: the share of the tank's water replaced.">
              <Input value={percent} onChange={(e) => setPercent(e.target.value)} inputMode="numeric" />
            </Field>
          )}
          <div className="sm:col-span-2 lg:col-span-3">
            <Field label="Notes (optional)">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={2} />
            </Field>
          </div>
        </div>
        <Checkbox
          label="Readings taken"
          description="Record water test values taken during the work."
          checked={withReadings}
          onChange={(e) => setWithReadings(e.target.checked)}
        />
        {withReadings && (
          <WaterValuesInput method={method} onMethod={setMethod} values={values} onValues={setValues} />
        )}
        <div className="flex gap-2">
          <Button type="submit" busy={record.isPending}>
            {schedule ? 'Mark done' : 'Record'}
          </Button>
          <Button type="button" variant="ghost" onClick={() => onDone(null)}>
            Cancel
          </Button>
        </div>
      </FormShell>
    </Card>
  );
}

function MaintenanceHistory({ tank }: { tank: Tank }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useCareAccess();
  const refresh = useRefreshMaintenance();
  const [includeVoided, setIncludeVoided] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logs = useInfiniteQuery({
    queryKey: ['tank-maintenance', tenantId, tank.id, includeVoided],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: MaintenanceLog[]; nextCursor: string | null }>(`/tanks/${tank.id}/maintenance`, {
        query: { includeVoided: includeVoided ? 'true' : undefined, cursor: pageParam, limit: 25 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const voidLog = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api<MaintenanceLog>(`/tank-maintenance/${id}/void`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const items = logs.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <Card title="Maintenance history" description="Newest first.">
      <div className="space-y-4">
        <Checkbox
          label="Include voided entries"
          checked={includeVoided}
          onChange={(e) => setIncludeVoided(e.target.checked)}
        />
        {error && <Alert>{error}</Alert>}
        {logs.isError ? (
          <Alert>{errorMessage(logs.error)}</Alert>
        ) : logs.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No maintenance recorded yet" />
        ) : (
          <>
            <Table head={['Done', 'Task', 'Details', 'By', ...(access.maintain ? [''] : [])]}>
              {items.map((l) => (
                <tr key={l.id} className={l.voidedAt ? 'text-ink-faint' : undefined}>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(l.performedAt)}</Td>
                  <Td className="font-medium">
                    {MAINTENANCE_TASKS[l.task]}
                    {l.scheduleId && <div className="text-xs font-normal text-ink-muted">scheduled</div>}
                  </Td>
                  <Td className="text-xs">
                    {l.waterChangePercent !== null && <div>{l.waterChangePercent}% of the water changed</div>}
                    {l.waterTestId && <div>Readings recorded (see test history)</div>}
                    {l.notes && <div className="text-ink-muted">{l.notes}</div>}
                    {l.voidedAt && (
                      <div className="text-danger">
                        Voided {formatDateTime(l.voidedAt)}: {l.voidReason}
                      </div>
                    )}
                    {l.waterChangePercent === null && !l.waterTestId && !l.notes && !l.voidedAt && '—'}
                  </Td>
                  <Td className="text-xs">{l.performedByName ?? '—'}</Td>
                  {access.maintain && (
                    <Td>
                      {!l.voidedAt && (
                        <ReasonAction
                          label="Void"
                          confirmLabel="Void entry"
                          busy={voidLog.isPending && voidLog.variables?.id === l.id}
                          onConfirm={(reason) => voidLog.mutate({ id: l.id, reason })}
                        />
                      )}
                    </Td>
                  )}
                </tr>
              ))}
            </Table>
            {logs.hasNextPage && (
              <Button variant="secondary" onClick={() => logs.fetchNextPage()} busy={logs.isFetchingNextPage}>
                Load more
              </Button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
