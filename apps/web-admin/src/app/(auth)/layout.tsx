import { Fish } from 'lucide-react';
import Image from 'next/image';
import type { ReactNode } from 'react';
import aquascape from '../../../public/images/aquascape.jpg';

// After the shadcn login-02 block: the form on one side, a photo on the other (wide screens).
// Photo: public/images/CREDITS.md (CC0).
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-svh lg:grid-cols-2">
      <main className="flex flex-col gap-4 p-6 md:p-10">
        <div className="flex items-center gap-2 font-medium">
          <div className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <Fish className="size-4" aria-hidden />
          </div>
          <span className="text-lg font-semibold tracking-tight">ABOS</span>
        </div>
        <div className="flex flex-1 items-center justify-center">
          <div className="w-full max-w-sm">{children}</div>
        </div>
        <p className="text-center text-xs text-muted-foreground lg:text-left">
          Aquatic Business Operating System
        </p>
      </main>
      <div className="relative hidden bg-muted lg:block">
        <Image
          src={aquascape}
          alt="A planted aquarium with driftwood, ferns and moss above the waterline"
          fill
          priority
          sizes="50vw"
          placeholder="blur"
          className="object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/10 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-10 text-white">
          <p className="max-w-md text-2xl font-semibold tracking-tight text-balance">
            Run the shop, the tanks and the livestock in one place.
          </p>
          <p className="mt-2 max-w-md text-sm text-white/80">
            Point of sale, stock and livestock ledgers, aquarium care, services and online orders.
          </p>
        </div>
      </div>
    </div>
  );
}
