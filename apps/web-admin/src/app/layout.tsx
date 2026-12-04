import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/lib/auth';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'ABOS', template: '%s · ABOS' },
  description: 'Aquatic Business Operating System',
  robots: { index: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
