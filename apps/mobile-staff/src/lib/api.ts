import * as SecureStore from 'expo-secure-store';
import { createApiClient, type RequestOptions, type TokenStore } from './client';

/**
 * The staff app's one API client. The API address comes from EXPO_PUBLIC_API_URL at build time; in
 * development an Android emulator reaches the computer's API at 10.0.2.2.
 */
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://127.0.0.1:4200/api/v1';

const KEY = 'abos.staff.refresh-token';
const secureStore: TokenStore = {
  get: () => SecureStore.getItemAsync(KEY),
  set: async (token) => {
    if (token) await SecureStore.setItemAsync(KEY, token);
    else await SecureStore.deleteItemAsync(KEY);
  },
};

let sessionEnded: () => void = () => undefined;
export function onSessionEnded(fn: () => void) {
  sessionEnded = fn;
}

/** The shop the technician works for now: sent as X-Tenant-Id on every signed-in request. */
let tenantId: string | null = null;
export function setTenant(id: string | null) {
  tenantId = id;
}
export const currentTenant = () => tenantId;

export const client = createApiClient({
  baseUrl: API_URL,
  store: secureStore,
  tenant: () => tenantId,
  onSessionEnded: () => sessionEnded(),
});

export function api<T>(path: string, options?: RequestOptions): Promise<T> {
  return client.request<T>(path, options);
}
