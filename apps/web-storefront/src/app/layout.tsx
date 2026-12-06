import '@fontsource-variable/fraunces/full.css';
import { GeistSans } from 'geist/font/sans';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/lib/session';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Online store', template: '%s' },
  description: 'Order from your aquarium shop for pickup or delivery.',
};

// Fonts come from packages (Geist via next/font/local, Fraunces via @fontsource), so builds need no network.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={GeistSans.variable}>
      <body className="min-h-screen font-sans antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
