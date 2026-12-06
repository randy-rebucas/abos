import { useRouter } from 'expo-router';
import { AiShopPicker, useAiShop } from '../../src/components/ai-shop';
import { Button, Card, Muted, Screen } from '../../src/components/ui';

/**
 * AI in the app (Milestone 10b): identification and the care assistant run on a linked shop's AI,
 * when that shop offers it. The compatibility check on an aquarium needs no AI and stays free.
 */
export default function AiHome() {
  const router = useRouter();
  const ai = useAiShop();
  const ready = ai.shopId !== null;
  return (
    <Screen refreshing={ai.shops.isRefetching} onRefresh={() => void ai.shops.refetch()}>
      <Card title="AI from your shop">
        <AiShopPicker
          ai={ai}
          freeNote="The compatibility check on an aquarium stays free: open an aquarium and choose Check compatibility."
        />
      </Card>
      <Card title="Identify a fish">
        <Muted>
          Take or choose up to four photos. You get possible species, not a confirmed identification.
        </Muted>
        <Button
          title="Identify from photos"
          disabled={!ready}
          onPress={() => router.push({ pathname: '/ai/identify', params: { linkId: ai.shopId ?? '' } })}
        />
        <Button
          title="Earlier identifications"
          variant="secondary"
          onPress={() => router.push('/ai/identifications')}
        />
      </Card>
      <Card title="Ask about care">
        <Muted>Answers come from published care knowledge and your own records, with their sources.</Muted>
        <Button
          title="Ask a question"
          disabled={!ready}
          onPress={() => router.push({ pathname: '/ai/care/new', params: { linkId: ai.shopId ?? '' } })}
        />
        <Button title="Your questions" variant="secondary" onPress={() => router.push('/ai/care')} />
      </Card>
      <Muted>
        What you ask, your photos and the answers are yours. The shop sees only that AI was used and what it
        cost.
      </Muted>
    </Screen>
  );
}
