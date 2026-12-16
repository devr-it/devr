import { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { Group, Row } from './ui';
import { Switch } from '~/components/ui/Switch';
import { userMessage } from '~/utils/userMessage';

/*
 * Settings → Where your apps go → "Made with Devr". Published apps show a
 * small badge in a bottom corner linking back here, unless an admin turns it
 * off for the whole workspace.
 */
export function MadeWithBadgeSetting() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void fetch('/api/share?prefs=1')
      .then((response) => (response.ok ? (response.json() as Promise<{ madeWithBadge?: boolean }>) : null))
      .then((data) => setOn(data?.madeWithBadge ?? true))
      .catch(() => setOn(true));
  }, []);

  const change = async (value: boolean) => {
    setBusy(true);

    try {
      const response = await fetch('/api/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'badge', value }),
      });

      const data = (await response.json().catch(() => null)) as { madeWithBadge?: boolean; error?: string } | null;

      if (!response.ok) {
        throw new Error(data?.error || 'Couldn’t save. Try again.');
      }

      setOn(Boolean(data?.madeWithBadge));
      toast.success(value ? 'Published apps show the badge.' : 'The badge is off for every app.');
    } catch (error) {
      toast.error(userMessage(error, 'Couldn’t save. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Group title="Badge on published apps" className="mt-8">
      <Row
        label="Show “Made with Devr”"
        htmlFor="made-with-badge"
        description="A small badge in the bottom corner of every published app, linking to Devr (and to the remix page of apps that allow it). People can close it; it never covers the app."
      >
        <Switch
          id="made-with-badge"
          checked={on ?? true}
          disabled={on === null || busy}
          aria-label="Show Made with Devr on published apps"
          onCheckedChange={(value) => void change(value)}
        />
      </Row>
    </Group>
  );
}
