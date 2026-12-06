'use client';

import type { StoreInfo } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api';
import { type Cart, emptyCart, loadCart, saveCart } from './cart';

interface StoreValue {
  slug: string;
  info: StoreInfo;
  /** The branch the buyer shops at (remembered in this browser). */
  branchId: string;
  setBranchId(id: string): void;
  cart: Cart;
  setCart(cart: Cart): void;
}

const StoreContext = createContext<StoreValue | null>(null);

export function useStore(): StoreValue {
  const v = useContext(StoreContext);
  if (!v) throw new Error('useStore outside the store layout');
  return v;
}

export function useStoreSlug(): string {
  return useParams<{ slug: string }>().slug;
}

export function useStoreInfo(slug: string) {
  return useQuery({
    queryKey: ['store', slug],
    queryFn: () => api<StoreInfo>(`/store/${slug}`),
    staleTime: 60_000,
  });
}

export function StoreProvider({
  slug,
  info,
  children,
}: {
  slug: string;
  info: StoreInfo;
  children: ReactNode;
}) {
  const branchKey = `abos.store.branch.${slug}`;
  const pick = useCallback(
    (stored: string | null) => info.branches.find((b) => b.id === stored)?.id ?? info.branches[0]?.id ?? '',
    [info.branches],
  );
  const [branchId, setBranch] = useState(() => pick(null));
  const [cart, setCartState] = useState<Cart>(emptyCart);
  useEffect(() => {
    setBranch(pick(localStorage.getItem(branchKey)));
    const read = () => setCartState(loadCart(slug));
    read();
    window.addEventListener('abos-cart', read);
    window.addEventListener('storage', read);
    return () => {
      window.removeEventListener('abos-cart', read);
      window.removeEventListener('storage', read);
    };
  }, [slug, branchKey, pick]);
  const value: StoreValue = {
    slug,
    info,
    branchId,
    setBranchId(id) {
      localStorage.setItem(branchKey, id);
      setBranch(id);
    },
    cart,
    setCart(next) {
      saveCart(slug, next);
      setCartState(next);
    },
  };
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}
