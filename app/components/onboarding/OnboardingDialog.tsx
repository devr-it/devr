import jsCookie from 'js-cookie';
import { useEffect, useState, type ChangeEvent, type ReactNode } from 'react';
import {
  EMPTY_MCP_TEXT,
  keysWithNew,
  LAST_STEP,
  parseMcpText,
  photoProblem,
  providerSwitches,
  SETUP_STEPS,
} from './onboarding-setup';
import { parseStoredKeys } from '~/components/chat/api-key-status';
import * as Modal from '~/components/ui/Dialog';
import * as apiKeyEvents from '~/lib/api/apiKeys';
import { setSecureCookie as writeSecureCookie } from '~/lib/api/secure-cookies';
import type { MCPConfig as McpServersConfig } from '~/lib/services/mcpService';
import { useMCPStore as useMcp } from '~/lib/stores/integrations/mcp';
import { providersStore, updateProviderSettings } from '~/lib/stores/integrations/providers';
import { updateProfile } from '~/lib/stores/profile';
import * as themes from '~/lib/stores/theme';
import * as themeTypes from '~/types/theme';
import * as appConstants from '~/utils/constants';

type ThemeId = themeTypes.Theme;

const INPUT_LOOK =
  'w-full rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 py-2 text-sm text-devr-elements-textPrimary outline-none focus:border-accent-500';

const CAPTION_LOOK = 'block text-sm font-medium';

const PHOTO_UNREADABLE = 'Could not read the image.';

/* What the four steps collect before anything is saved. */
interface SetupDraft {
  name: string;
  photo: string;
  provider: string;
  key: string;
  mcp: string;
  theme: ThemeId;
}

function Problem({ text, look = 'mt-2 text-xs' }: { text: string; look?: string }) {
  if (!text) {
    return null;
  }

  return (
    <p role="alert" className={`${look} text-red-500`}>
      {text}
    </p>
  );
}

/* A captioned form field; the control receives the id its caption points at. */
function Labelled(props: { field: string; caption: string; extra?: string; children: (fieldId: string) => ReactNode }) {
  const fieldId = `onboarding-${props.field}`;

  return (
    <>
      <label className={props.extra ? `${CAPTION_LOOK} ${props.extra}` : CAPTION_LOOK} htmlFor={fieldId}>
        {props.caption}
      </label>
      {props.children(fieldId)}
    </>
  );
}

/* Encodes an image file as a base64 data URL; any read failure becomes PHOTO_UNREADABLE. */
async function imageAsDataUrl(file: File): Promise<string> {
  let bytes: Uint8Array;

  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new Error(PHOTO_UNREADABLE);
  }

  let binary = '';

  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }

  return `data:${file.type || 'application/octet-stream'};base64,${btoa(binary)}`;
}

/* Stores the picked provider's key and leaves only that provider switched on. */
function rememberProvider(chosen: string, secret: string) {
  const merged = keysWithNew(parseStoredKeys(jsCookie.get('apiKeys')), chosen, secret);

  if (merged) {
    writeSecureCookie('apiKeys', JSON.stringify(merged), { expires: 365 });

    const detail: apiKeyEvents.ApiKeysUpdatedDetail = { apiKeys: merged, providerName: chosen };
    window.dispatchEvent(new CustomEvent(apiKeyEvents.API_KEYS_UPDATED_EVENT, { detail }));
  }

  const toggles = providerSwitches(Object.keys(providersStore.get()), chosen, secret);
  Object.entries(toggles).forEach(([provider, enabled]) => updateProviderSettings(provider, { enabled }));

  const snapshot: Record<string, unknown> = {};

  for (const [provider, info] of Object.entries(providersStore.get())) {
    snapshot[provider] = info.settings;
  }

  jsCookie.set('providers', JSON.stringify(snapshot));
}

/* The first-run setup: name and photo, an AI provider, MCP servers, then the theme. */
export default function OnboardingDialog({ onComplete }: { onComplete: () => void }) {
  const [stepIndex, setStepIndex] = useState(0);

  const [draft, setDraft] = useState<SetupDraft>(() => ({
    name: '',
    photo: '',
    provider: '',
    key: '',
    mcp: EMPTY_MCP_TEXT,
    theme: themes.themeStore.get(),
  }));

  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const mcpLoaded = useMcp((state) => state.isInitialized);
  const loadMcp = useMcp((state) => state.initialize);
  const storeMcpSettings = useMcp((state) => state.updateSettings);

  useEffect(() => {
    if (mcpLoaded) {
      return;
    }

    loadMcp().catch(() => undefined);
  }, [mcpLoaded, loadMcp]);

  const step = SETUP_STEPS[stepIndex];
  const onLastStep = stepIndex === LAST_STEP;

  const edit =
    <K extends keyof SetupDraft>(field: K) =>
    (event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
      const next = event.target.value as SetupDraft[K];
      setDraft((before) => ({ ...before, [field]: next }));
    };

  const choosePhoto = async (event: ChangeEvent<HTMLInputElement>) => {
    const [picked] = Array.from(event.target.files ?? []);

    // Clear the input so choosing the same file again still fires a change.
    event.target.value = '';

    if (!picked) {
      return;
    }

    const rejection = photoProblem(picked);

    if (rejection) {
      setProblem(rejection);
      return;
    }

    try {
      const dataUrl = await imageAsDataUrl(picked);
      setDraft((before) => ({ ...before, photo: dataUrl }));
      setProblem('');
    } catch {
      setProblem(PHOTO_UNREADABLE);
    }
  };

  const storeMcpStep = async (): Promise<boolean> => {
    const result = parseMcpText<McpServersConfig>(draft.mcp);

    if (!result.ok) {
      setProblem(result.error);
      return false;
    }

    setBusy(true);

    try {
      await storeMcpSettings({ ...useMcp.getState().settings, mcpConfig: result.config });
      return true;
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : 'Could not save MCP configuration.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  /* Persists the current step; false keeps the person on it. */
  const commitStep = async (): Promise<boolean> => {
    if (step.key === 'mcp') {
      return storeMcpStep();
    }

    if (step.key === 'profile') {
      const trimmed = draft.name.trim();
      updateProfile(trimmed ? { username: trimmed, avatar: draft.photo } : { avatar: draft.photo });
    } else if (step.key === 'provider') {
      rememberProvider(draft.provider, draft.key);
    } else if (step.key === 'appearance') {
      themes.setTheme(draft.theme);
    }

    return true;
  };

  const advance = async () => {
    setProblem('');

    const committed = await commitStep();

    if (!committed) {
      return;
    }

    if (onLastStep) {
      onComplete();
      return;
    }

    setStepIndex((index) => index + 1);
  };

  const retreat = () => {
    setProblem('');
    setStepIndex((index) => index - 1);
  };

  let primaryLabel = 'Continue';

  if (busy) {
    primaryLabel = 'Saving…';
  } else if (onLastStep) {
    primaryLabel = 'Finish setup';
  }

  const photoPreview = draft.photo.startsWith('data:image/');

  return (
    <Modal.DialogRoot open>
      <Modal.Dialog
        showCloseButton={false}
        backdropClassName="!bg-black/40 !backdrop-blur-sm"
        className="max-h-[90vh] w-[min(560px,calc(100vw-2rem))] overflow-y-auto !rounded-[22px] !border-devr-elements-borderColor !bg-devr-elements-background-depth-1 p-7 !text-devr-elements-textPrimary shadow-[var(--studio-shadow-lg)]"
      >
        <header className="mb-5">
          <div className="mb-2 text-xs font-medium text-devr-elements-textSecondary">{`Step ${stepIndex + 1} of ${SETUP_STEPS.length}`}</div>
          <div aria-hidden="true" className="mb-3 flex gap-1">
            {SETUP_STEPS.map((each, position) => {
              const reached = position <= stepIndex;
              const fill = reached ? 'bg-accent-500' : 'bg-devr-elements-background-depth-3';

              return <span key={each.key} className={`h-1 flex-1 rounded-full ${fill}`} />;
            })}
          </div>
          <Modal.DialogTitle className="text-xl font-semibold">{step.title}</Modal.DialogTitle>
          <Modal.DialogDescription className="mt-1 text-sm !text-devr-elements-textSecondary">
            {step.description}
          </Modal.DialogDescription>
        </header>

        {step.key === 'profile' ? (
          <section className="space-y-3">
            <Labelled field="name" caption="Name">
              {(fieldId) => (
                <input id={fieldId} autoFocus className={INPUT_LOOK} value={draft.name} onChange={edit('name')} />
              )}
            </Labelled>
            <div>
              <span className="mb-2 block text-sm font-medium">Your photo (optional)</span>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex h-14 cursor-pointer items-center rounded-[10px] border border-dashed border-devr-elements-borderColor px-3 text-xs text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2">
                  <input
                    className="sr-only"
                    type="file"
                    accept="image/*"
                    onChange={(event) => void choosePhoto(event)}
                  />
                  Upload image
                </label>
                {photoPreview ? (
                  <img
                    alt="Your photo preview"
                    src={draft.photo}
                    className="h-14 w-14 rounded-full border border-devr-elements-borderColor object-cover"
                  />
                ) : null}
              </div>
              <Problem text={problem} />
            </div>
          </section>
        ) : null}

        {step.key === 'provider' ? (
          <section className="space-y-3">
            <Labelled field="provider" caption="AI provider">
              {(fieldId) => (
                <select id={fieldId} className={INPUT_LOOK} value={draft.provider} onChange={edit('provider')}>
                  <option value="">None for now</option>
                  {appConstants.PROVIDER_LIST.map(({ name: providerLabel }) => (
                    <option value={providerLabel} key={providerLabel}>
                      {providerLabel}
                    </option>
                  ))}
                </select>
              )}
            </Labelled>
            <Labelled field="api-key" caption="API key">
              {(fieldId) => (
                <input
                  id={fieldId}
                  className={INPUT_LOOK}
                  type="password"
                  autoComplete="new-password"
                  value={draft.key}
                  onChange={edit('key')}
                />
              )}
            </Labelled>
          </section>
        ) : null}

        {step.key === 'mcp' ? (
          <section className="space-y-3">
            <Labelled field="mcp" caption="MCP configuration">
              {(fieldId) => (
                <textarea
                  id={fieldId}
                  className={`${INPUT_LOOK} resize-y font-mono !text-xs`}
                  rows={9}
                  spellCheck={false}
                  value={draft.mcp}
                  onChange={edit('mcp')}
                />
              )}
            </Labelled>
            <Problem text={problem} look="text-sm" />
          </section>
        ) : null}

        {step.key === 'appearance' ? (
          <section className="space-y-4">
            <Labelled field="theme" caption="Theme" extra="mb-1">
              {(fieldId) => (
                <select id={fieldId} className={INPUT_LOOK} value={draft.theme} onChange={edit('theme')}>
                  {themeTypes.THEMES.map((choice) => (
                    <option value={choice.id} key={choice.id}>
                      {choice.name}
                    </option>
                  ))}
                </select>
              )}
            </Labelled>
          </section>
        ) : null}

        <footer className="mt-6 flex items-center justify-end gap-2">
          {stepIndex > 0 ? (
            <button
              type="button"
              className="appearance-none rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-3 px-4 py-2 text-sm text-devr-elements-textPrimary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
              onClick={retreat}
            >
              Back
            </button>
          ) : null}
          <button
            type="button"
            className="rounded-md bg-accent-500 px-4 py-2 text-sm font-medium text-onaccent hover:bg-accent-600 disabled:opacity-60"
            disabled={busy}
            onClick={() => void advance()}
          >
            {primaryLabel}
          </button>
        </footer>
      </Modal.Dialog>
    </Modal.DialogRoot>
  );
}
