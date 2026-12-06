import { useState } from 'react';
import { Button, Card, Field, Heading, Muted, Notice, Screen } from '../src/components/ui';
import { useAuth } from '../src/lib/auth';
import { errorText } from '../src/lib/client';

/** Email and password, then the six-digit code (or a recovery code) when the account uses two steps. */
export default function SignIn() {
  const { signIn, verifyMfa } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const r = await signIn(email.trim(), password);
      if (r !== 'ok') {
        setMfaToken(r.mfaToken);
        setPassword('');
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    if (!mfaToken) return;
    setBusy(true);
    setError(null);
    try {
      await verifyMfa(mfaToken, useRecovery ? { recoveryCode: code.trim() } : { code: code.trim() });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (mfaToken)
    return (
      <Screen>
        <Heading>Two-step sign-in</Heading>
        <Muted>
          {useRecovery
            ? 'Enter one of the recovery codes you saved when you turned on two-step sign-in.'
            : 'Enter the six-digit code from your authenticator app.'}
        </Muted>
        <Card>
          <Field
            label={useRecovery ? 'Recovery code' : 'Code'}
            value={code}
            onChangeText={setCode}
            autoCapitalize="none"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            keyboardType={useRecovery ? 'default' : 'number-pad'}
            maxLength={useRecovery ? 32 : 6}
            onSubmitEditing={() => void verify()}
          />
          {error ? <Notice text={error} /> : null}
          <Button
            title="Verify"
            onPress={() => void verify()}
            busy={busy}
            disabled={useRecovery ? code.trim().length < 8 : !/^\d{6}$/.test(code.trim())}
          />
          <Button
            title={useRecovery ? 'Use a code from the app' : 'Use a recovery code'}
            variant="secondary"
            onPress={() => {
              setUseRecovery(!useRecovery);
              setCode('');
              setError(null);
            }}
          />
          <Button
            title="Start again"
            variant="secondary"
            onPress={() => {
              setMfaToken(null);
              setCode('');
              setError(null);
            }}
          />
        </Card>
      </Screen>
    );

  return (
    <Screen>
      <Heading>ABOS Technician</Heading>
      <Muted>
        Sign in with your ABOS staff account. Your assigned jobs are downloaded to this device so you can
        record work without a connection.
      </Muted>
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
        <Button title="Sign in" onPress={() => void submit()} busy={busy} disabled={!email || !password} />
      </Card>
    </Screen>
  );
}
