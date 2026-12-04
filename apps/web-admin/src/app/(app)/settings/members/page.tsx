'use client';

import type { Branch, Invitation, Member, Role } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, Fragment, useState } from 'react';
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
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface Access {
  roleIds: string[];
  allBranches: boolean;
  branchIds: string[];
}

/** Role and branch pickers shared by the invite form and the member editor. */
function AccessPicker({
  value,
  onChange,
  roles,
  branches,
}: {
  value: Access;
  onChange: (v: Access) => void;
  roles: Role[];
  branches: Branch[];
}) {
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">Roles</legend>
        {roles.map((r) => (
          <Checkbox
            key={r.id}
            label={r.name}
            description={
              r.permissions.length
                ? `${r.permissions.length} permission${r.permissions.length > 1 ? 's' : ''}`
                : 'No permissions yet'
            }
            checked={value.roleIds.includes(r.id)}
            onChange={() => onChange({ ...value, roleIds: toggle(value.roleIds, r.id) })}
          />
        ))}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">Branches</legend>
        <Checkbox
          label="All branches"
          description="Including branches added later"
          checked={value.allBranches}
          onChange={() => onChange({ ...value, allBranches: !value.allBranches })}
        />
        {!value.allBranches &&
          branches
            .filter((b) => b.status === 'active')
            .map((b) => (
              <Checkbox
                key={b.id}
                label={b.name}
                checked={value.branchIds.includes(b.id)}
                onChange={() => onChange({ ...value, branchIds: toggle(value.branchIds, b.id) })}
              />
            ))}
      </fieldset>
    </div>
  );
}

export default function MembersPage() {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const canManage = auth.can('members.manage');
  const members = useQuery({
    queryKey: ['members', tenantId],
    queryFn: () => api<{ items: Member[] }>('/members'),
  });
  const roles = useQuery({ queryKey: ['roles', tenantId], queryFn: () => api<{ items: Role[] }>('/roles') });
  const branches = useQuery({
    queryKey: ['branches', tenantId],
    queryFn: () => api<{ items: Branch[] }>('/branches'),
  });
  const invitations = useQuery({
    queryKey: ['invitations', tenantId],
    queryFn: () => api<{ items: Invitation[] }>('/invitations'),
    enabled: canManage,
  });

  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Access>({ roleIds: [], allBranches: false, branchIds: [] });
  const [invite, setInvite] = useState<Access & { email: string }>({
    email: '',
    roleIds: [],
    allBranches: false,
    branchIds: [],
  });
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['members', tenantId] }),
      qc.invalidateQueries({ queryKey: ['invitations', tenantId] }),
      qc.invalidateQueries({ queryKey: ['roles', tenantId] }),
    ]);
  const fail = (e: unknown) => setMessage({ kind: 'error', text: errorMessage(e) });

  const save = useMutation({
    mutationFn: (id: string) => api(`/members/${id}`, { method: 'PATCH', body: draft }),
    onSuccess: async () => {
      setEditing(null);
      setMessage({ kind: 'success', text: 'Access updated.' });
      await refresh();
    },
    onError: fail,
  });
  const setStatus = useMutation({
    mutationFn: (m: Member) =>
      api(`/members/${m.id}`, {
        method: 'PATCH',
        body: { status: m.status === 'active' ? 'suspended' : 'active' },
      }),
    onSuccess: refresh,
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (m: Member) => api(`/members/${m.id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: fail,
  });
  const send = useMutation({
    mutationFn: () => api('/invitations', { method: 'POST', body: invite }),
    onSuccess: async () => {
      setMessage({ kind: 'success', text: `Invitation sent to ${invite.email}.` });
      setInvite({ email: '', roleIds: [], allBranches: false, branchIds: [] });
      await refresh();
    },
    onError: fail,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/invitations/${id}/revoke`, { method: 'POST' }),
    onSuccess: refresh,
    onError: fail,
  });

  const roleName = (id: string) => roles.data?.items.find((r) => r.id === id)?.name ?? 'Unknown role';
  const branchName = (id: string) => branches.data?.items.find((b) => b.id === id)?.name ?? 'Unknown branch';
  const pending = invitations.data?.items.filter((i) => i.status === 'pending') ?? [];

  return (
    <>
      <PageHeader
        title="Members"
        description="People who work in this business, what they can do, and which branches they see."
      />
      <div className="space-y-6">
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
        <Card title="Team">
          {members.isLoading ? (
            <Loading />
          ) : members.error ? (
            <Alert>{errorMessage(members.error)}</Alert>
          ) : members.data?.items.length ? (
            <Table head={['Person', 'Roles', 'Branches', 'Status', '']}>
              {members.data.items.map((m) => (
                <Fragment key={m.id}>
                  <tr>
                    <Td>
                      <div className="font-medium">{m.name}</div>
                      <div className="text-xs text-ink-muted">{m.email}</div>
                    </Td>
                    <Td>
                      {m.isOwner ? (
                        <Badge tone="brand">Owner</Badge>
                      ) : m.roleIds.length ? (
                        <div className="flex flex-wrap gap-1">
                          {m.roleIds.map((r) => (
                            <Badge key={r}>{roleName(r)}</Badge>
                          ))}
                        </div>
                      ) : (
                        <span className="text-ink-faint">No roles</span>
                      )}
                    </Td>
                    <Td>
                      {m.allBranches
                        ? 'All branches'
                        : m.branchIds.map(branchName).join(', ') || (
                            <span className="text-ink-faint">None</span>
                          )}
                    </Td>
                    <Td>
                      <Badge tone={m.status === 'active' ? 'success' : 'warn'}>{m.status}</Badge>
                    </Td>
                    <Td className="whitespace-nowrap text-right">
                      {canManage && !m.isOwner && (
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="secondary"
                            onClick={() => {
                              setEditing(editing === m.id ? null : m.id);
                              setDraft({
                                roleIds: m.roleIds,
                                allBranches: m.allBranches,
                                branchIds: m.branchIds,
                              });
                            }}
                          >
                            {editing === m.id ? 'Close' : 'Edit'}
                          </Button>
                          <Button variant="secondary" onClick={() => setStatus.mutate(m)}>
                            {m.status === 'active' ? 'Suspend' : 'Reactivate'}
                          </Button>
                          <Button
                            variant="danger"
                            onClick={() => {
                              if (confirm(`Remove ${m.name} from this business?`)) remove.mutate(m);
                            }}
                          >
                            Remove
                          </Button>
                        </div>
                      )}
                    </Td>
                  </tr>
                  {editing === m.id && (
                    <tr>
                      <td colSpan={5} className="bg-canvas px-4 py-4">
                        <AccessPicker
                          value={draft}
                          onChange={setDraft}
                          roles={roles.data?.items ?? []}
                          branches={branches.data?.items ?? []}
                        />
                        <div className="mt-4">
                          <Button onClick={() => save.mutate(m.id)} busy={save.isPending}>
                            Save access
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </Table>
          ) : (
            <EmptyState title="No members" />
          )}
        </Card>

        {canManage && (
          <>
            <Card
              title="Invite someone"
              description="They get an email link. They must sign in with the same address to accept."
            >
              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  send.mutate();
                }}
                className="space-y-5"
              >
                <Field label="Email">
                  <Input
                    type="email"
                    value={invite.email}
                    onChange={(e) => setInvite({ ...invite, email: e.target.value })}
                    required
                    className="max-w-sm"
                  />
                </Field>
                <AccessPicker
                  value={invite}
                  onChange={(v) => setInvite({ ...invite, ...v })}
                  roles={roles.data?.items ?? []}
                  branches={branches.data?.items ?? []}
                />
                <Button type="submit" busy={send.isPending}>
                  Send invitation
                </Button>
              </form>
            </Card>

            <Card title="Pending invitations">
              {invitations.isLoading ? (
                <Loading />
              ) : pending.length ? (
                <Table head={['Email', 'Expires', '']}>
                  {pending.map((i) => (
                    <tr key={i.id}>
                      <Td>{i.email}</Td>
                      <Td>{new Date(i.expiresAt).toLocaleString()}</Td>
                      <Td className="text-right">
                        <Button variant="danger" onClick={() => revoke.mutate(i.id)}>
                          Revoke
                        </Button>
                      </Td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <EmptyState title="No pending invitations" />
              )}
            </Card>
          </>
        )}
      </div>
    </>
  );
}
