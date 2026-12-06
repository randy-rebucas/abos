import Link from 'next/link';

/** There is no directory of shops: each shop shares its own store link. */
export default function Home() {
  return (
    <main className="mx-auto max-w-xl px-4 py-24 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">Online store</h1>
      <p className="mt-3 text-ink-muted">
        Open the link your aquarium shop gave you to see what they sell online, order for pickup or delivery,
        and follow your orders.
      </p>
      <p className="mt-6 text-sm">
        <Link href="/sign-in" className="font-medium text-brand-700 hover:underline">
          Sign in
        </Link>
      </p>
    </main>
  );
}
