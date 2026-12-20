import { useEffect, useState } from 'react';
import { BookOpen, NotebookPen, UserRound } from 'lucide-react';
import Account from './Account';
import { brand } from './brand';
import { AppShell, Skeleton, ToastProvider, type NavItem } from './components/ui';
import { currentSession, signOut, type User } from './lib/api';
import Notes from './Notes';
import SignIn from './SignIn';

/*
 * The app frame (AppShell) with the example Notes screen, behind sign-in
 * (app/auth/ and app/routers/auth.py on the API). Signed-out people see the
 * sign-in screen; signed-in people get the app and the Account screen. If the
 * API answers 404 for /api/auth/me (no sign-in), the app stays open. Replace
 * Notes with the real app's screens; keep the gate.
 */
type Session = { signIn: boolean; user: User | null };

export default function App() {
  const [session, setSession] = useState<Session | undefined>(undefined);
  const [screen, setScreen] = useState('notes');

  useEffect(() => {
    document.title = brand.name;
    currentSession()
      .then(setSession)
      .catch(() => setSession({ signIn: false, user: null }));
  }, []);

  if (session === undefined) {
    return (
      <div role="status" aria-label="Loading" className="flex min-h-screen items-center justify-center">
        <Skeleton className="h-10 w-10 rounded-xl" />
      </div>
    );
  }

  const { user } = session;

  if (session.signIn && !user) {
    return <SignIn onSignedIn={(signedIn) => setSession({ signIn: true, user: signedIn })} />;
  }

  const leave = () => signOut().finally(() => setSession({ signIn: true, user: null }));
  const nav: NavItem[] = user
    ? [
        { id: 'notes', label: 'Notes', icon: NotebookPen },
        { id: 'account', label: 'Account', icon: UserRound },
      ]
    : [
        { id: 'notes', label: 'Notes', icon: NotebookPen },
        { id: 'docs', label: 'API reference', icon: BookOpen, href: '/docs' },
      ];

  return (
    <ToastProvider>
      <AppShell
        appName={brand.name}
        nav={nav}
        current={screen}
        onNavigate={setScreen}
        user={user ?? undefined}
        onSignOut={user ? leave : undefined}
      >
        {user && screen === 'account' ? <Account user={user} onSignOut={leave} /> : <Notes />}
      </AppShell>
    </ToastProvider>
  );
}
