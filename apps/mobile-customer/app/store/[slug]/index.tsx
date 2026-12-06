import type { StoreCatalogEntry, StoreInfo } from '@abos/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Empty,
  Field,
  Loading,
  Muted,
  Notice,
  Row,
  Screen,
} from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { useBusiness, useCarts } from '../../../src/lib/cart';
import { errorText } from '../../../src/lib/client';
import { formatMoney } from '../../../src/lib/shop';

type Page = { items: StoreCatalogEntry[]; nextCursor: string | null };

/**
 * A linked shop's online store (Milestone 11c): what it sells at a branch, with stock, and for a
 * wholesale buyer the business's prices. Opened from the Shops tab.
 */
export default function StoreCatalog() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const router = useRouter();
  const carts = useCarts();
  const cart = carts.cart(slug);
  const { business, trade, setTrade } = useBusiness(slug);
  const info = useQuery({ queryKey: ['store', slug], queryFn: () => api<StoreInfo>(`/store/${slug}`) });
  const [branchId, setBranchId] = useState<string | null>(null);
  useEffect(() => {
    const branches = info.data?.branches ?? [];
    if (branches.length > 0 && !branches.some((b) => b.id === branchId))
      setBranchId(
        cart.branchId && branches.some((b) => b.id === cart.branchId) ? cart.branchId : branches[0]!.id,
      );
  }, [info.data, branchId, cart.branchId]);
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const catalog = useInfiniteQuery({
    queryKey: ['store', slug, 'catalog', branchId, q, trade],
    queryFn: ({ pageParam }) =>
      api<Page>(`/store/${slug}/catalog`, {
        query: {
          branchId: branchId!,
          q: q || undefined,
          cursor: pageParam,
          limit: 30,
          wholesale: trade ? 'true' : undefined,
        },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !!branchId,
  });

  if (info.isPending) return <Loading />;
  if (info.error) return <Notice text={errorText(info.error)} />;
  const s = info.data;
  const money = (v: number) => formatMoney(v, s.currency);
  const items = catalog.data?.pages.flatMap((p) => p.items) ?? [];
  const n = cart.items.length;

  return (
    <Screen refreshing={catalog.isRefetching} onRefresh={() => void catalog.refetch()}>
      <Stack.Screen options={{ title: s.name }} />
      {s.branches.length === 0 ? (
        <Notice kind="info" text="This store is not taking orders right now." />
      ) : null}
      {business ? (
        <Card title={trade ? `Ordering for ${business.business}` : 'Shopping for yourself'}>
          <Muted>
            {trade
              ? `${business.hasPriceList ? 'Prices are the business’s. ' : ''}The shop confirms each order before it is ready.`
              : 'Shop prices, as any customer.'}
          </Muted>
          <Button
            title={trade ? 'Shop for myself instead' : `Order for ${business.business}`}
            variant="secondary"
            onPress={() => setTrade(!trade)}
          />
        </Card>
      ) : null}
      {s.branches.length > 1 ? (
        <Card title="Shop at">
          {s.branches.map((b) => (
            <Row
              key={b.id}
              title={b.name}
              subtitle={b.address ?? undefined}
              onPress={() => setBranchId(b.id)}
              right={branchId === b.id ? <Badge tone="brand" text="Chosen" /> : undefined}
            />
          ))}
        </Card>
      ) : null}
      <Field label="Search" value={text} onChangeText={setText} placeholder="What are you looking for?" />
      {n > 0 ? (
        <Button
          title={`Cart (${n} ${n === 1 ? 'item' : 'items'})`}
          onPress={() => router.push(`/store/${slug}/cart`)}
        />
      ) : null}
      {catalog.error ? <Notice text={errorText(catalog.error)} /> : null}
      {catalog.isPending && branchId ? (
        <Loading />
      ) : items.length === 0 ? (
        <Empty title="Nothing here yet">Try another search or branch.</Empty>
      ) : (
        <Card>
          {items.map((i) => (
            <Row
              key={`${i.kind}:${i.id}`}
              title={i.name}
              subtitle={[
                trade && i.wholesaleFrom !== null && i.wholesaleFrom < i.priceFrom
                  ? `From ${money(i.wholesaleFrom)} (shop ${money(i.priceFrom)})`
                  : `${money(i.priceFrom)}${i.kind === 'livestock' ? ' each' : ''}`,
                i.category,
              ]
                .filter(Boolean)
                .join(' · ')}
              right={!i.available ? <Badge tone="warn" text="Out of stock" /> : undefined}
              onPress={() => router.push(`/store/${slug}/${i.kind}/${i.id}?branchId=${branchId}`)}
            />
          ))}
        </Card>
      )}
      {catalog.hasNextPage ? (
        <Button
          title="Show more"
          variant="secondary"
          busy={catalog.isFetchingNextPage}
          onPress={() => void catalog.fetchNextPage()}
        />
      ) : null}
      <Muted>Prices include VAT.</Muted>
    </Screen>
  );
}
