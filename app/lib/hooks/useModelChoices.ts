import { useEffect, useState } from 'react';
import { API_KEYS_UPDATED_EVENT } from '~/lib/api/apiKeys';
import type { PickerGroup } from '~/lib/team/model-catalog';

export interface ModelChoices {
  /** Services with a key that Auto can route between. */
  providers: string[];
  groups: PickerGroup[];
  loaded: boolean;
}

const EMPTY: ModelChoices = { providers: [], groups: [], loaded: false };

/** The named models this workspace can use, from /api/model-choices; refreshed when keys change. */
export function useModelChoices(): ModelChoices {
  const [choices, setChoices] = useState<ModelChoices>(EMPTY);

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const response = await fetch('/api/model-choices', { credentials: 'same-origin' });

        if (!response.ok) {
          throw new Error(String(response.status));
        }

        const data = (await response.json()) as Partial<ModelChoices>;

        if (active) {
          setChoices({
            providers: Array.isArray(data.providers) ? data.providers : [],
            groups: Array.isArray(data.groups) ? data.groups : [],
            loaded: true,
          });
        }
      } catch {
        if (active) {
          setChoices({ ...EMPTY, loaded: true });
        }
      }
    };

    void load();

    const reload = () => void load();
    window.addEventListener(API_KEYS_UPDATED_EVENT, reload);

    return () => {
      active = false;
      window.removeEventListener(API_KEYS_UPDATED_EVENT, reload);
    };
  }, []);

  return choices;
}
