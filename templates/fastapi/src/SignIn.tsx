import { useState, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, Mail, User as UserIcon } from 'lucide-react';
import { brand } from './brand';
import { Button, Input } from './components/ui';
import { signIn, signUp, type User } from './lib/api';

/*
 * Sign in / create account, backed by /api/auth. The first account created
 * becomes the app's admin. Keep this screen; restyle the brand panel to fit the app.
 */

type Errors = Partial<Record<'email' | 'password', string>>;

function validate(email: string, password: string, signingUp: boolean): Errors {
  const errors: Errors = {};

  if (!/^\S+@\S+\.\S+$/.test(email)) {
    errors.email = 'Enter an email address like name@company.com';
  }

  if (!password) {
    errors.password = 'Enter your password';
  } else if (signingUp && password.length < 8) {
    errors.password = 'Use at least 8 characters';
  }

  return errors;
}

export default function SignIn({ onSignedIn }: { onSignedIn: (user: User) => void }) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const signingUp = mode === 'signup';
  const errors = touched ? validate(email, password, signingUp) : {};

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    setError('');

    if (Object.keys(validate(email, password, signingUp)).length > 0) {
      return;
    }

    setBusy(true);

    try {
      onSignedIn(signingUp ? await signUp(email, password, name.trim()) : await signIn(email, password));
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const switchMode = () => {
    setMode(signingUp ? 'signin' : 'signup');
    setTouched(false);
    setError('');
  };

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="relative hidden overflow-hidden bg-primary p-10 text-primary-foreground lg:flex lg:flex-col">
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-[0.14] [background-image:linear-gradient(to_right,currentColor_1px,transparent_1px),linear-gradient(to_bottom,currentColor_1px,transparent_1px)] [background-size:44px_44px] [mask-image:radial-gradient(ellipse_at_top_left,black,transparent_70%)]"
        />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-br from-white/[0.06] via-transparent to-black/25" />
        <div aria-hidden="true" className="absolute -bottom-40 -right-40 h-[520px] w-[520px] rounded-full bg-white/10 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/15 text-base font-semibold ring-1 ring-white/25 backdrop-blur">
            {brand.name.charAt(0)}
          </span>
          <span className="text-lg font-semibold">{brand.name}</span>
        </div>
        <div className="relative mt-auto max-w-md">
          <p className="text-[34px] font-semibold leading-[1.15] tracking-tight">{brand.tagline}</p>
        </div>
        <p className="relative mt-10 text-sm opacity-70">
          © {new Date().getFullYear()} {brand.name}
        </p>
      </aside>

      <main className="flex items-center justify-center px-5 py-12 sm:px-8">
        <div className="w-full max-w-[380px] animate-pop-in">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-base font-semibold text-primary-foreground shadow-card">
              {brand.name.charAt(0)}
            </span>
            <span className="text-lg font-semibold text-foreground">{brand.name}</span>
          </div>

          <h1 className="text-[28px] font-semibold leading-9 text-foreground">{signingUp ? 'Create your account' : 'Welcome back'}</h1>
          <p className="mt-2 text-[15px] text-muted">
            {signingUp ? `Get started with ${brand.name} in less than a minute.` : `Sign in to continue to ${brand.name}.`}
          </p>

          <form onSubmit={submit} noValidate className="mt-8 space-y-4">
            {signingUp && (
              <Input
                label="Your name"
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Sara Ahmed"
                leading={<UserIcon />}
              />
            )}
            <Input
              label="Email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@company.com"
              leading={<Mail />}
              error={errors.email}
            />
            <Input
              label="Password"
              type={showPassword ? 'text' : 'password'}
              autoComplete={signingUp ? 'new-password' : 'current-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={signingUp ? 'At least 8 characters' : 'Your password'}
              leading={<Lock />}
              error={errors.password}
              trailing={
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="rounded-md p-2 text-muted transition hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              }
            />

            {error && (
              <p role="alert" className="rounded-lg border border-danger/20 bg-danger/[0.06] px-3 py-2.5 text-sm text-danger">
                {error}
              </p>
            )}

            <Button type="submit" size="lg" loading={busy} className="w-full">
              {signingUp ? 'Create account' : 'Sign in'}
              {!busy && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-muted">
            {signingUp ? 'Already have an account?' : 'New here?'}{' '}
            <button type="button" onClick={switchMode} className="font-medium text-primary-ink hover:underline">
              {signingUp ? 'Sign in' : 'Create an account'}
            </button>
          </p>
        </div>
      </main>
    </div>
  );
}
