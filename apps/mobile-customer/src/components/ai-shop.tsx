import type { MyShop } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { keys } from '../lib/hooks';
import { aiAllowanceText, aiReasonText, aiShops, pickAiShop } from '../lib/shop';
import { Choice, Muted, Notice } from './ui';

/** The person's shop links with their CRM link and AI access (GET /me/shops). */
export function useShops() {
  return useQuery({ queryKey: keys.shops, queryFn: () => api<{ items: MyShop[] }>('/me/shops') });
}

/**
 * Which linked shop's AI answers: the person picks one when several offer it. `shopId` is null
 * when none does. `initial` is a shop chosen on an earlier screen.
 */
export function useAiShop(initial?: string | null) {
  const shops = useShops();
  const [chosen, setChosen] = useState<string | null>(initial || null);
  const items = shops.data?.items ?? [];
  const shopId = pickAiShop(items, chosen);
  return { shops, items, open: aiShops(items), shopId, setShopId: setChosen };
}

/** The shop choice, or why no shop's AI can be used. */
export function AiShopPicker({ ai, freeNote }: { ai: ReturnType<typeof useAiShop>; freeNote?: string }) {
  const { shops, items, open, shopId, setShopId } = ai;
  if (shops.isPending) return <Muted>Checking your shops…</Muted>;
  if (shops.error) return <Notice text="Could not load your shops. Pull down to try again." />;
  const active = items.filter((s) => s.status === 'active');
  if (open.length === 0)
    return (
      <>
        <Notice
          kind="info"
          text={
            active.length === 0
              ? 'AI in the app runs on a linked shop. Link the shop you buy from first.'
              : active.length === 1
                ? aiReasonText(active[0]!.ai.reason)
                : `None of your shops offers AI in the app right now. ${active
                    .map((s) => `${s.shop.name}: ${aiReasonText(s.ai.reason)}`)
                    .join(' ')}`
          }
        />
        {freeNote ? <Muted>{freeNote}</Muted> : null}
      </>
    );
  const current = open.find((s) => s.id === shopId) ?? open[0]!;
  const allowance = aiAllowanceText(current.ai);
  return (
    <>
      {open.length > 1 ? (
        <Choice
          label="Shop whose AI answers"
          options={Object.fromEntries(open.map((s) => [s.id, s.shop.name])) as Record<string, string>}
          value={current.id}
          onChange={setShopId}
        />
      ) : (
        <Muted>Answered by AI from {current.shop.name}.</Muted>
      )}
      {allowance ? <Muted>{allowance}</Muted> : null}
    </>
  );
}
