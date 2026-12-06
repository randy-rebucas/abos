import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Field, Muted, Notice, Screen } from '../src/components/ui';
import { useAuth } from '../src/lib/auth';
import { errorText } from '../src/lib/client';

export default function Register() {
  const { register, signIn } = useAuth();
  const router = useRouter();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await register(name.trim(), email.trim(), password);
      await signIn(email.trim(), password);
      router.replace('/');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Card>
        <Field label="Your name" value={name} onChangeText={setName} autoComplete="name" />
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="new-password"
          hint="At least 12 characters."
        />
        {error ? <Notice text={error} /> : null}
        <Button
          title="Create account"
          onPress={() => void submit()}
          busy={busy}
          disabled={!name || !email || password.length < 12}
        />
      </Card>
      <Muted>
        We email you a link to confirm your address. You can keep aquariums and reminders straight away;
        linking a shop and sharing an aquarium wait until the address is confirmed.
      </Muted>
    </Screen>
  );
}
