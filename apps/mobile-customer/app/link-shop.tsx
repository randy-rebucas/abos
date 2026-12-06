import { useLocalSearchParams } from 'expo-router';
import { LinkShop } from '../src/components/link-shop';
import { Screen } from '../src/components/ui';

/** Opened by the shop's QR code: abos-customer://link-shop?code=XXXXXXXX. */
export default function LinkShopFromLink() {
  const { code } = useLocalSearchParams<{ code?: string }>();
  return (
    <Screen>
      <LinkShop initialCode={typeof code === 'string' ? code : undefined} />
    </Screen>
  );
}
