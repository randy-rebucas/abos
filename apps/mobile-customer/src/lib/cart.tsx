import type { StoreViewer } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import * as WebBrowser from 'expo-web-browser';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { api } from './api';
import { type Cart, emptyCart, parseReturnUrl, returnUrl } from './store';

/**
 * The person's carts while the app is open, one per shop (Milestone 11c), and whether they order for
 * their business there. Carts are not kept when the app closes; the API prices them again anyway.
 */
interface CartsValue {
  cart(slug: string): Cart;
  setCart(slug: string, cart: Cart): void;
  /** Ordering for the business (when the person is its buyer); on by default. */
  trade(slug: string): boolean;
  setTrade(slug: string, on: boolean): void;
}

const CartsContext = createContext<CartsValue | null>(null);

export function CartsProvider({ children }: { children: ReactNode }) {
  const [carts, setCarts] = useState<Record<string, Cart>>({});
  const [trades, setTrades] = useState<Record<string, boolean>>({});
  const value: CartsValue = {
    cart: (slug) => carts[slug] ?? emptyCart(),
    setCart: (slug, cart) => setCarts((cur) => ({ ...cur, [slug]: cart })),
    trade: (slug) => trades[slug] ?? true,
    setTrade: (slug, on) => setTrades((cur) => ({ ...cur, [slug]: on })),
  };
  return <CartsContext.Provider value={value}>{children}</CartsContext.Provider>;
}

export function useCarts(): CartsValue {
  const v = useContext(CartsContext);
  if (!v) throw new Error('useCarts outside CartsProvider');
  return v;
}

/** The business the person may order for at this shop (ADR-040), and whether they do now. */
export function useBusiness(slug: string) {
  const carts = useCarts();
  const viewer = useQuery({
    queryKey: ['store', slug, 'viewer'],
    queryFn: () => api<StoreViewer>(`/store/${slug}/viewer`),
    staleTime: 30_000,
  });
  const business = viewer.data?.wholesale ?? null;
  return {
    business,
    trade: !!business && carts.trade(slug),
    setTrade: (on: boolean) => carts.setTrade(slug, on),
  };
}

/**
 * Opens PayMongo's checkout in the in-app browser and waits for it to come back through the
 * storefront's return page. Says only whether PayMongo returned to the app saying "paid"; the order
 * screen then asks the API to read the checkout, which is what counts.
 */
export async function openCheckout(checkoutUrl: string, orderId: string): Promise<{ paid: boolean }> {
  const result = await WebBrowser.openAuthSessionAsync(checkoutUrl, returnUrl(orderId));
  if (result.type !== 'success') return { paid: false };
  const back = parseReturnUrl(result.url);
  return { paid: back?.orderId === orderId.toLowerCase() && back.paid };
}
