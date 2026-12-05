'use client';

import type { Customer } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  AddressFields,
  type AddressValues,
  addressBody,
  CustomerFields,
  customerBody,
  customerFormValues,
  EMPTY_ADDRESS,
  FormShell,
} from '@/components/customer-form';
import { Alert, BackLink, Button, Card, Checkbox, Field, PageHeader, Select } from '@/components/ui';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useCrmAccess, usePriceLists } from '@/lib/crm';

export default function NewCustomerPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useCrmAccess();
  const priceLists = usePriceLists('active', access.priceLists);
  const [values, setValues] = useState(customerFormValues());
  const [withAddress, setWithAddress] = useState(false);
  const [address, setAddress] = useState<AddressValues>(EMPTY_ADDRESS);
  const [priceListId, setPriceListId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<Customer>('/customers', {
        method: 'POST',
        body: {
          ...customerBody(values),
          address: withAddress ? addressBody(address) : null,
          ...(access.priceLists ? { priceListId: priceListId || null } : {}),
        },
      }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ['customers', tenantId] });
      router.push(`/customers/${c.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.manage) return <Alert>Your role does not include adding customers (customers.manage).</Alert>;

  return (
    <>
      <BackLink href="/customers">Customers</BackLink>
      <PageHeader title="New customer" description="The code is given automatically." />
      <FormShell
        onSubmit={() => {
          setError(null);
          create.mutate();
        }}
        className="space-y-6"
      >
        <Card title="Details">
          <CustomerFields value={values} onChange={setValues} />
        </Card>
        <Card title="Address">
          <div className="space-y-4">
            <Checkbox
              label="Add an address"
              description="It becomes the default address printed on invoices."
              checked={withAddress}
              onChange={(e) => setWithAddress(e.target.checked)}
            />
            {withAddress && <AddressFields value={address} onChange={setAddress} />}
          </div>
        </Card>
        {access.priceLists && (
          <Card title="Wholesale prices">
            <Field
              label="Price list"
              hint="Prices from this list apply at the till when the customer is on the sale."
            >
              <Select
                value={priceListId}
                onChange={(e) => setPriceListId(e.target.value)}
                className="max-w-sm"
              >
                <option value="">Normal prices</option>
                {priceLists.data?.items.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          </Card>
        )}
        {error && <Alert>{error}</Alert>}
        <div className="flex gap-2">
          <Button type="submit" busy={create.isPending}>
            Add customer
          </Button>
          <Button type="button" variant="ghost" onClick={() => router.push('/customers')}>
            Cancel
          </Button>
        </div>
      </FormShell>
    </>
  );
}
