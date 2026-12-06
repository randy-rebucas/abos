import { GeistSans } from 'geist/font/sans';
import type { Metadata } from 'next';
import { ThemeProvider } from 'next-themes';
import type { ReactNode } from 'react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Providers } from '@/lib/auth';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'ABOS', template: '%s · ABOS' },
  description: 'Aquatic Business Operating System',
  robots: { index: false },
};

// Geist from the `geist` package (next/font/local), so builds need no network for fonts.
// The theme (light, dark or the system's) is a class on <html>, set before paint by next-themes.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={GeistSans.variable} suppressHydrationWarning>
      <body className="min-h-screen font-sans antialiased">
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <Providers>
            <TooltipProvider>{children}</TooltipProvider>
          </Providers>
        </ThemeProvider>
      </body>
    </html>
  );
}
