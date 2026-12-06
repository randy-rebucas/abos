import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { api } from './api';

/**
 * Push notifications for reminders and shop notices (ADR-036). An Expo push token needs a real
 * device and the build's EAS project id; without either the app says so, and notifications still
 * arrive in the in-app list. The server may also have push switched off (PUSH_PROVIDER unset).
 */
export type PushState =
  { kind: 'on'; serverSends: boolean } | { kind: 'denied' } | { kind: 'unavailable'; reason: string };

const DEVICE_KEY = 'abos.push-device';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export async function registerPush(): Promise<PushState> {
  if (!Device.isDevice)
    return { kind: 'unavailable', reason: 'Push notifications need a real phone, not a simulator.' };
  const projectId = (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId;
  if (!projectId)
    return { kind: 'unavailable', reason: 'This build of the app is not set up for push notifications.' };
  if (Platform.OS === 'android')
    await Notifications.setNotificationChannelAsync('reminders', {
      name: 'Reminders',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
  if (status !== 'granted') return { kind: 'denied' };
  const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  const res = await api<{ id: string; pushConfigured: boolean }>('/me/push-devices', {
    method: 'POST',
    body: {
      token,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
      deviceName: Device.deviceName ?? null,
    },
  });
  await SecureStore.setItemAsync(DEVICE_KEY, res.id);
  return { kind: 'on', serverSends: res.pushConfigured };
}

/** On sign-out: this device stops getting the person's notifications. */
export async function unregisterPush(): Promise<void> {
  const id = await SecureStore.getItemAsync(DEVICE_KEY);
  if (!id) return;
  await api(`/me/push-devices/${id}`, { method: 'DELETE' }).catch(() => undefined);
  await SecureStore.deleteItemAsync(DEVICE_KEY);
}
