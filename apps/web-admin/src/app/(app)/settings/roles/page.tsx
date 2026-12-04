'use client';

import type { Role } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface PermissionInfo {
  key: string;
  module: string;
  description: string;
}

interface Draft {
  id: string | null;
  name: string;
  description: string;
  permissions: string[];
}

const EMPTY: Draft = { id: null, name: '', description: '', permissions: [] };

export default function RolesPage() {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const canManage = auth.can('roles.manage');
  // Custom roles are a plan feature (spec §14); removing one stays possible after a downgrade.
  const planAllows = auth.has('access.custom_roles');
  const canEdit = canManage && planAllows;
  const roles = useQuery({ queryKey: ['roles', tenantId], queryFn: () => api<{ items: Role[] }>('/roles') });
  const catalog = useQuery({
    queryKey: ['permissions'],
    queryFn: () => api<{ items: PermissionInfo[] }>('/permissions', { tenant: false }),
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (d: Draft) => {
      const body = { name: d.name, description: d.description || null, permissions: d.permissions };
      return d.id
        ? api(`/roles/${d.id}`, { method: 'PATCH', body })
        : api('/roles', { method: 'POST', body });
    },
    onSuccess: async () => {
      setDraft(null);
      setError(null);
      await qc.invalidateQueries({ queryKey: ['roles', tenantId] });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/roles/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['roles', tenantId] }),
    onError: (e) => setError(errorMessage(e)),
  });

  const describe = (key: string) => catalog.data?.items.find((p) => p.key === key)?.description ?? key;
  const modules = [...new Set(catalog.data?.items.map((p) => p.module))];

  return (
    <>
      <PageHeader
        title="Roles"
        description="A role is a set of permissions. Built-in roles cannot be changed; create a custom role for anything different."
        actions={canEdit && !draft && <Button onClick={() => setDraft(EMPTY)}>New role</Button>}
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {canManage && !planAllows && (
          <Alert kind="info">
            Custom roles come with the Enterprise plan. The built-in roles below are available on every plan.
          </Alert>
        )}
        {draft && (
          <Card
            title={draft.id ? `Edit ${draft.name}` : 'New role'}
            description="You can only grant permissions you hold yourself."
          >
            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                save.mutate(draft);
              }}
              className="space-y-5"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name">
                  <Input
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Description">
                  <Input
                    value={draft.description}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  />
                </Field>
              </div>
              {modules.map((mod) => (
                <fieldset key={mod} className="space-y-2">
                  <legend className="mb-1 text-sm font-semibold capitalize">{mod}</legend>
                  {catalog.data?.items
                    .filter((p) => p.module === mod)
                    .map((p) => (
                      <Checkbox
                        key={p.key}
                        label={p.description}
                        description={p.key}
                        checked={draft.permissions.includes(p.key)}
                        disabled={!auth.can(p.key as never)}
                        onChange={() =>
                          setDraft({
                            ...draft,
                            permissions: draft.permissions.includes(p.key)
                              ? draft.permissions.filter((x) => x !== p.key)
                              : [...draft.permissions, p.key],
                          })
                        }
                      />
                    ))}
                </fieldset>
              ))}
              <div className="flex gap-2">
                <Button type="submit" busy={save.isPending}>
                  Save role
                </Button>
                <Button type="button" variant="secondary" onClick={() => setDraft(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          </Card>
        )}
        {roles.isLoading ? (
          <Loading />
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {roles.data?.items.map((r) => (
              <Card
                key={r.id}
                title={r.name}
                description={r.description ?? undefined}
                actions={
                  r.isSystem ? (
                    <Badge>Built-in</Badge>
                  ) : canManage ? (
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        disabled={!planAllows}
                        onClick={() =>
                          setDraft({
                            id: r.id,
                            name: r.name,
                            description: r.description ?? '',
                            permissions: r.permissions,
                          })
                        }
                      >
                        Edit
                      </Button>
                      <Button
                        variant="danger"
                        onClick={() => confirm(`Delete the role ${r.name}?`) && remove.mutate(r.id)}
                      >
                        Delete
                      </Button>
                    </div>
                  ) : undefined
                }
              >
                {r.permissions.length ? (
                  <ul className="space-y-1 text-sm">
                    {r.permissions.map((p) => (
                      <li key={p}>{describe(p)}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-ink-muted">
                    No permissions yet. Later modules add theirs to this role.
                  </p>
                )}
                <p className="mt-3 text-xs text-ink-faint">
                  {r.memberCount} member{r.memberCount === 1 ? '' : 's'}
                </p>
              </Card>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
