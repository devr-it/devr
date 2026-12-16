import { useCallback, useEffect, useRef, useState } from 'react';
import type { InfraView } from '~/lib/team/infra';

/*
 * Own-hosting status of a project, from /api/infra. Polls every few seconds
 * while something is happening (setup, publishing, deploying), and slowly
 * otherwise while `active` (the panel is open).
 */

export async function infraRequest<T = InfraView>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch('/api/infra', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const data = (await response.json().catch(() => ({}))) as T & { error?: string };

  if (!response.ok) {
    // The answer stays on the error: a stopped publish carries what it found (`migrations`).
    throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { data });
  }

  return data;
}

export function isBusy(view: InfraView | null): boolean {
  const infra = view?.infra;
  const exportStatus = view?.hosting?.github?.status;

  if (exportStatus === 'queued' || exportStatus === 'publishing') {
    return true;
  }

  if (!infra) {
    return false;
  }

  return (
    infra.status === 'queued' ||
    infra.status === 'provisioning' ||
    infra.deploy.tone === 'busy' ||
    infra.tasks.some((task) => task.state === 'running' || task.state === 'waiting')
  );
}

export function useInfra(projectKey: string | undefined, active: boolean) {
  const [view, setView] = useState<InfraView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const load = useCallback(async () => {
    if (!projectKey) {
      return;
    }

    try {
      const response = await fetch(`/api/infra?project=${encodeURIComponent(projectKey)}`);

      if (response.ok) {
        setView((await response.json()) as InfraView);
      } else if (response.status === 404 || response.status === 401) {
        setView(null);
      }
    } catch {
      // Offline for a moment: keep what we have and try again on the next tick.
    } finally {
      setLoaded(true);
    }
  }, [projectKey]);

  useEffect(() => {
    setView(null);
    setLoaded(false);
    void load();
  }, [load]);

  const busy = isBusy(view);

  useEffect(() => {
    clearTimeout(timer.current);

    if (!projectKey || (!busy && !active)) {
      return undefined;
    }

    timer.current = setTimeout(() => void load(), busy ? 3000 : 20_000);

    return () => clearTimeout(timer.current);
  }, [view, busy, active, projectKey, load]);

  return { view, setView, loaded, reload: load, busy };
}
