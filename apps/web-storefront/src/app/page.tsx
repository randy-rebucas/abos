import Image from 'next/image';
import Link from 'next/link';

/** There is no directory of shops: each shop shares its own store link. */
export default function Home() {
  return (
    <main className="relative isolate flex min-h-screen items-end overflow-hidden bg-abyss sm:items-center">
      <Image
        src="/images/aquascape.jpg"
        alt=""
        fill
        preload
        sizes="100vw"
        className="-z-10 object-cover object-[65%_center]"
      />
      <div className="absolute inset-0 -z-10 bg-gradient-to-t from-abyss via-abyss/70 to-abyss/20 sm:bg-gradient-to-r" />
      <div className="mx-auto w-full max-w-7xl px-6 py-16 sm:px-10">
        <div className="max-w-lg">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-brand-200">Aquarium shops online</p>
          <h1 className="mt-4 font-display text-4xl font-medium leading-[1.08] text-white sm:text-5xl">
            Your aquarium shop, open whenever you are.
          </h1>
          <p className="mt-5 leading-relaxed text-white/75">
            Open the link your shop gave you to see what they sell online, order for pickup or delivery, and
            follow your orders.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href="/sign-in"
              className="inline-flex min-h-12 items-center rounded-full bg-white px-7 font-medium text-abyss hover:bg-brand-50"
            >
              Sign in
            </Link>
            <Link
              href="/sign-up"
              className="inline-flex min-h-12 items-center rounded-full border border-white/40 px-7 font-medium text-white hover:bg-white/10"
            >
              Create an account
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
