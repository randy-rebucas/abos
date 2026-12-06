import { Link } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Field, Heading, Muted, Notice, Screen } from '../src/components/ui';
import { useAuth } from '../src/lib/auth';
import { errorText } from '../src/lib/client';
import { colors } from '../src/theme';

export default function SignIn() {
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mfa, setMfa] = useState(false);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const r = await signIn(email.trim(), password);
      if (r === 'mfa') setMfa(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Heading>Your aquariums, with you</Heading>
      <Muted>Sign in with your ABOS account. It is the same account you use with your shop.</Muted>
      <Card>
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          textContentType="username"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
          onSubmitEditing={() => void submit()}
        />
        {error ? <Notice text={error} /> : null}
        {mfa ? (
          <Notice
            kind="info"
            text="This account uses two-step sign-in, which the app does not support yet. Sign in on the ABOS website, or use an account without two-step sign-in."
          />
        ) : null}
        <Button title="Sign in" onPress={() => void submit()} busy={busy} disabled={!email || !password} />
      </Card>
      <Link href="/register" style={{ color: colors.brand700, textAlign: 'center', padding: 8 }}>
        No account yet? Create one
      </Link>
    </Screen>
  );
}
