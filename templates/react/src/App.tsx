import { Sparkles } from 'lucide-react';
import { EmptyState } from './components/ui';

/*
 * The first screen while Devr builds the app. Build every screen from the
 * UI kit in src/components/ui; brand colours live in src/index.css.
 */
export default function App() {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <EmptyState
        icon={Sparkles}
        title="Your app starts here"
        description="Devr is building it now. Screens appear here as soon as they are ready."
        className="w-full max-w-lg border-solid bg-surface shadow-card"
      />
    </main>
  );
}
