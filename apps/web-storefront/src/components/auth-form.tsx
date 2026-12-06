'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Alert, Button, Field, Input } from './ui';

/** Only paths on this site may follow a sign-in (never another origin). */
export function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

export function AuthForm({ mode }: { mode: 'sign-in' | 'sign-up' }) {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get('next'));
  const s = useSession();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const other = mode === 'sign-in' ? '/sign-up' : '/sign-in';

  return (
    <main className="grid min-h-screen lg:grid-cols-[1fr_1.1fr]">
      <div className="flex flex-col px-6 py-10 sm:px-12">
        <Link
          href={next}
          className="text-sm font-medium text-ink-muted hover:text-ink"
        >
          ← Back
        </Link>
        <div className="mx-auto my-auto w-full max-w-sm py-12">
      <h1 className="font-display text-4xl font-medium">
        {mode === 'sign-in' ? 'Welcome back' : 'Create your account'}
      </h1>
      <p className="mt-2 text-sm text-ink-muted">
        {mode === 'sign-in'
          ? 'Use your ABOS account (the same one as the aquarium app).'
          : 'One account for every shop on ABOS and the aquarium app. We email you a link to confirm your address before you can order.'}
      </p>
      <form
        className="mt-6 space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            if (mode === 'sign-in') await s.signIn(email.trim(), password);
            else await s.signUp(name.trim(), email.trim(), password);
            router.replace(next);
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {mode === 'sign-up' && (
          <Field label="Your name">
            <Input
              value={name}
              required
              maxLength={120}
              autoComplete="name"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
        )}
        <Field label="Email">
          <Input
            type="email"
            value={email}
            required
            autoComplete="email"
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label="Password" hint={mode === 'sign-up' ? 'At least 12 characters.' : undefined}>
          <Input
            type="password"
            value={password}
            required
            autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {error && <Alert>{error}</Alert>}
        <Button type="submit" size="lg" busy={busy} className="w-full">
          {mode === 'sign-in' ? 'Sign in' : 'Create account'}
        </Button>
      </form>
      <p className="mt-6 text-center text-sm">
        {mode === 'sign-in' ? 'New here? ' : 'Have an account? '}
        <Link
          href={`${other}?next=${encodeURIComponent(next)}`}
          className="font-medium text-brand-700 hover:underline"
        >
          {mode === 'sign-in' ? 'Create an account' : 'Sign in'}
        </Link>
      </p>
        </div>
      </div>
      <div className="relative hidden overflow-hidden bg-abyss lg:block">
        <Image src="/images/discus.jpg" alt="" fill preload sizes="55vw" className="object-cover" />
        <div className="absolute inset-0 bg-gradient-to-t from-abyss/85 via-abyss/10 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-12 text-white">
          <p className="max-w-md font-display text-3xl font-medium leading-snug">
            One account for every aquarium shop on ABOS, and for the aquarium app.
          </p>
          <p className="mt-3 max-w-md text-sm text-white/70">
            Order online, follow your orders, and pick up when they are ready.
          </p>
        </div>
      </div>
    </main>
  );
}
