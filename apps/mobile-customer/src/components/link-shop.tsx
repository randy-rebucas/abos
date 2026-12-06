import { formatLinkCode, type ShopPreview } from '@abos/contracts';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { api } from '../lib/api';
import { cleanCode, codeFromScan } from '../lib/forms';
import { keys, useAction } from '../lib/hooks';
import { radius } from '../theme';
import { Button, Card, Field, Muted, Notice } from './ui';

/**
 * Links the person to a shop: a typed code, a scanned QR code, or the app link the QR opens. The
 * shop's name is shown before anything is linked, and linking shares nothing by itself.
 */
export function LinkShop({ initialCode }: { initialCode?: string }) {
  const router = useRouter();
  const [code, setCode] = useState(initialCode ? cleanCode(initialCode) : '');
  const [scanning, setScanning] = useState(false);
  const [preview, setPreview] = useState<ShopPreview | null>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const scanned = useRef(false);
  const lookup = useAction((c: string) => api<ShopPreview>('/me/shops/lookup', { query: { code: c } }));
  const link = useAction(
    (c: string) => api<{ id: string }>('/me/shops', { method: 'POST', body: { code: c } }),
    [keys.shops],
  );

  async function find(c: string) {
    setPreview(null);
    const r = await lookup.run(c);
    if (r) setPreview(r.value);
  }

  useEffect(() => {
    if (initialCode && cleanCode(initialCode).length === 8) void find(cleanCode(initialCode));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCode]);

  async function startScan() {
    if (!permission?.granted && !(await requestPermission()).granted) {
      lookup.setError('Camera access is off. Type the code instead, or allow the camera in Settings.');
      return;
    }
    scanned.current = false;
    setScanning(true);
  }

  if (preview)
    return (
      <Card title={preview.name}>
        {preview.alreadyLinked ? (
          <Muted>You are already linked to this shop.</Muted>
        ) : (
          <Muted>
            Linking lets you share chosen aquariums with {preview.name}, read-only. Nothing is shared until
            you choose an aquarium, and you can unlink at any time.
          </Muted>
        )}
        {link.error ? <Notice text={link.error} /> : null}
        {preview.alreadyLinked ? (
          <Button title="Go to my shops" onPress={() => router.replace('/shops')} />
        ) : (
          <Button
            title={`Link ${preview.name}`}
            busy={link.busy}
            onPress={async () => {
              if (await link.run(code)) router.replace('/shops');
            }}
          />
        )}
        <Button title="Use another code" variant="secondary" onPress={() => setPreview(null)} />
      </Card>
    );

  return (
    <Card>
      {scanning ? (
        <View style={{ height: 280, borderRadius: radius, overflow: 'hidden' }}>
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => {
              if (scanned.current) return;
              const c = codeFromScan(data);
              if (!c) {
                lookup.setError('That QR code is not an ABOS shop code.');
                return;
              }
              scanned.current = true;
              setScanning(false);
              setCode(c);
              void find(c);
            }}
          />
        </View>
      ) : null}
      <Button
        title={scanning ? 'Stop scanning' : 'Scan the shop’s QR code'}
        variant="secondary"
        onPress={() => (scanning ? setScanning(false) : void startScan())}
      />
      <Field
        label="Or type the shop’s code"
        value={code.length > 4 ? formatLinkCode(code) : code}
        onChangeText={(t) => setCode(cleanCode(t))}
        autoCapitalize="characters"
        autoCorrect={false}
        placeholder="XXXX-XXXX"
      />
      {lookup.error ? <Notice text={lookup.error} /> : null}
      <Button
        title="Find shop"
        onPress={() => void find(code)}
        busy={lookup.busy}
        disabled={code.length !== 8}
      />
    </Card>
  );
}
