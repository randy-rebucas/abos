import { LinkShop } from '../../src/components/link-shop';
import { Muted, Screen } from '../../src/components/ui';

export default function LinkShopScreen() {
  return (
    <Screen>
      <Muted>
        Ask your shop for its ABOS code. It is shown at the counter as a QR code and as XXXX-XXXX.
      </Muted>
      <LinkShop />
    </Screen>
  );
}
