import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api, type AuthUser, type DemoAccount } from '../api';
import { Notice, Spinner } from '../components/ui';
import { useToast } from '../lib/toast';

/**
 * Sign-in. The demo accounts are listed as one-click buttons because an
 * evaluator should not have to copy credentials out of a README.
 */
export function LoginPage({ onSignedIn }: { onSignedIn: (user: AuthUser) => void }) {
  const toast = useToast();
  const [accounts, setAccounts] = useState<DemoAccount[]>([]);
  const [demoPassword, setDemoPassword] = useState('');
  const [notice, setNotice] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .demoAccounts()
      .then((result) => {
        if (cancelled) return;
        setAccounts(result.accounts);
        setDemoPassword(result.password);
        setNotice(result.notice);
        const first = result.accounts[0];
        if (first) {
          setEmail(first.email);
          setPassword(result.password);
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        // Not fatal: the form still works if someone knows the credentials.
        if (error instanceof ApiError && error.code === 'NETWORK_ERROR') {
          setFormError(
            'Cannot reach the API. Start it with: php -S 127.0.0.1:8080 -t backend/public backend/public/router.php',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function signIn(withEmail: string, withPassword: string): Promise<void> {
    setPending(withEmail);
    setFormError(null);
    try {
      const result = await api.login(withEmail, withPassword);
      onSignedIn(result.user);
    } catch (error) {
      const apiError = toast.error(error, 'Sign-in failed');
      setFormError(apiError?.message ?? 'Sign-in failed.');
    } finally {
      setPending(null);
    }
  }

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    void signIn(email, password);
  }

  return (
    <div className="login-wrap">
      <div className="login">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            CS
          </span>
          <span>
            CleanShift
            <span className="brand-sub" style={{ display: 'block' }}>
              Demo environment
            </span>
          </span>
        </div>

        <h1 style={{ marginTop: '1rem' }}>Sign in</h1>
        <p>Shift planning and daily work for a cleaning company.</p>

        {formError !== null && (
          <div style={{ marginBottom: '0.8rem' }}>
            <Notice tone="danger" title="Could not sign in">
              {formError}
            </Notice>
          </div>
        )}

        <form onSubmit={onSubmit}>
          <div className="field">
            <label htmlFor="email">E-mail</label>
            <input
              id="email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </div>
          <button type="submit" className="primary" style={{ width: '100%' }} disabled={pending !== null}>
            {pending !== null ? <Spinner label="Signing in" /> : 'Sign in'}
          </button>
        </form>

        {accounts.length > 0 && (
          <>
            <h4 style={{ marginTop: '1.2rem', color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.06em', fontSize: '0.72rem' }}>
              Demo accounts (password: {demoPassword})
            </h4>
            <div className="demo-accounts">
              {accounts.map((account) => (
                <button
                  key={account.email}
                  type="button"
                  className="demo-account"
                  disabled={pending !== null}
                  onClick={() => void signIn(account.email, demoPassword)}
                >
                  <span>
                    <span className="who">{account.name}</span>
                    <span className="tiny-text faint" style={{ display: 'block' }}>
                      {account.email}
                    </span>
                  </span>
                  <span className="spacer" />
                  <span className="badge accent">{account.role}</span>
                </button>
              ))}
            </div>
          </>
        )}

        {notice !== '' && (
          <p className="tiny-text faint" style={{ marginTop: '1rem', marginBottom: 0 }}>
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}
