import { useEffect, useState } from 'react';
import { NotebookPen, UserRound } from 'lucide-react';
import Account from './Account';
import { brand } from './brand';
import { AppShell, Skeleton, ToastProvider } from './components/ui';
import { currentUser, signOut, type User } from './lib/api';
import Notes from './Notes';
import SignIn from './SignIn';

/*
 * Signed out: the sign-in screen. Signed in: the app frame (AppShell) with the
 * example Notes screen and the Account screen. Replace Notes with the real
 * app's screens; keep the sign-in gate.
 */
const nav = [
  { id: 'notes', label: 'Notes', icon: NotebookPen },
  { id: 'account', label: 'Account', icon: UserRound },
];

export default function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [screen, setScreen] = useState('notes');

  useEffect(() => {
    document.title = brand.name;
    currentUser()
      .then(setUser)
      .catch(() => setUser(null));
  }, []);

  if (user === undefined) {
    return (
      <div role="status" aria-label="Loading" className="flex min-h-screen items-center justify-center">
        <Skeleton className="h-10 w-10 rounded-xl" />
      </div>
    );
  }

  if (!user) {
    return <SignIn onSignedIn={setUser} />;
  }

  const leave = () => signOut().finally(() => setUser(null));

  return (
    <ToastProvider>
      <AppShell appName={brand.name} nav={nav} current={screen} onNavigate={setScreen} user={user} onSignOut={leave}>
        {screen === 'notes' ? <Notes /> : <Account user={user} onSignOut={leave} />}
      </AppShell>
    </ToastProvider>
  );
}
