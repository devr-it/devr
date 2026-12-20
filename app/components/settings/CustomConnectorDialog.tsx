import { useId, useState, type FormEvent } from 'react';
import { toast } from 'react-toastify';
import { FieldError, focusRing, inputClass, primaryButton, secondaryButton } from './ui';
import { Dialog, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import {
  connectorNames,
  DEFAULT_AUTH_HEADER,
  EMPTY_CONNECTOR_FORM,
  hasErrors,
  hasSavedToken,
  serverConfigToForm,
  upsertConnector,
  validateConnectorForm,
  type CustomConnectorErrors,
  type CustomConnectorForm,
} from '~/lib/connectors/custom-connectors';
import type { MCPServerConfig } from '~/lib/services/mcpService';
import { useMCPStore } from '~/lib/stores/integrations/mcp';
import { classNames } from '~/utils/classNames';

interface CustomConnectorDialogProps {
  /** The connector being edited; leave out to add a new one. */
  editingName?: string;
  initialConfig?: MCPServerConfig;
  onClose: () => void;
}

export function CustomConnectorDialog({ editingName, initialConfig, onClose }: CustomConnectorDialogProps) {
  const updateSettings = useMCPStore((state) => state.updateSettings);

  const [form, setForm] = useState<CustomConnectorForm>(() =>
    editingName && initialConfig ? serverConfigToForm(editingName, initialConfig) : EMPTY_CONNECTOR_FORM,
  );

  const [errors, setErrors] = useState<CustomConnectorErrors>({});
  const [advanced, setAdvanced] = useState(() => Boolean(form.token) || hasSavedToken(initialConfig));
  const [saving, setSaving] = useState(false);
  const id = useId();

  const field = (key: keyof CustomConnectorForm) => ({
    id: `${id}-${key}`,
    value: form[key],
    'aria-invalid': errors[key] ? true : undefined,
    'aria-describedby': errors[key] ? `${id}-${key}-error` : undefined,
    onChange: (event: { target: { value: string } }) => {
      setForm((current) => ({ ...current, [key]: event.target.value }));
      setErrors((current) => ({ ...current, [key]: undefined }));
    },
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();

    const settings = useMCPStore.getState().settings;
    const problems = validateConnectorForm(form, connectorNames(settings), editingName);

    if (hasErrors(problems)) {
      setErrors(problems);

      if (problems.authHeader || problems.token) {
        setAdvanced(true);
      }

      return;
    }

    setSaving(true);

    try {
      await updateSettings(upsertConnector(settings, form, editingName));

      const name = form.name.trim();
      const server = useMCPStore.getState().serverTools[name];

      if (server?.status === 'available') {
        const count = Object.keys(server.tools ?? {}).length;
        toast.success(`${name} is connected with ${count} ${count === 1 ? 'tool' : 'tools'}`);
      } else {
        toast.warn(`${name} was saved, but Devr can’t reach it yet. Check the address and token.`);
      }

      onClose();
    } catch {
      toast.error('This connector could not be saved. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogRoot open onOpenChange={(open) => !open && !saving && onClose()}>
      <Dialog
        onClose={onClose}
        className="max-h-[90vh] w-[min(520px,calc(100vw-2rem))] overflow-y-auto !rounded-[20px] !bg-devr-elements-background-depth-1 p-6"
      >
        <form onSubmit={(event) => void submit(event)} noValidate>
          <DialogTitle>{editingName ? `Edit ${editingName}` : 'Add custom connector'}</DialogTitle>
          <DialogDescription>
            Use the remote MCP server address from the service’s settings or help page.
          </DialogDescription>

          <div className="mt-5 space-y-4">
            <div>
              <label htmlFor={`${id}-name`} className="block text-[13px] font-medium text-devr-elements-textPrimary">
                Name
              </label>
              <input
                {...field('name')}
                autoFocus
                autoComplete="off"
                placeholder="For example, Linear"
                className={classNames(inputClass, 'mt-1.5')}
              />
              <FieldError id={`${id}-name-error`} message={errors.name} />
            </div>

            <div>
              <label htmlFor={`${id}-url`} className="block text-[13px] font-medium text-devr-elements-textPrimary">
                Remote MCP server URL
              </label>
              <input
                {...field('url')}
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://example.com/mcp"
                className={classNames(inputClass, 'mt-1.5')}
              />
              <FieldError id={`${id}-url-error`} message={errors.url} />
            </div>

            <div className="rounded-[12px] border border-devr-elements-borderColor">
              <button
                type="button"
                aria-expanded={advanced}
                aria-controls={`${id}-advanced`}
                onClick={() => setAdvanced((value) => !value)}
                className={classNames(
                  'flex w-full items-center justify-between rounded-[12px] bg-transparent px-3.5 py-2.5 text-left text-[13px] font-medium text-devr-elements-textPrimary',
                  focusRing,
                )}
              >
                Advanced
                <span aria-hidden="true" className={advanced ? 'i-ph:caret-up' : 'i-ph:caret-down'} />
              </button>
              {advanced ? (
                <div
                  id={`${id}-advanced`}
                  className="space-y-4 border-t border-devr-elements-borderColor px-3.5 py-3.5"
                >
                  <p className="text-[12.5px] text-devr-elements-textSecondary">
                    Only needed when the service gives you a token. It is sent with every request to this server.
                  </p>
                  <div>
                    <label
                      htmlFor={`${id}-token`}
                      className="block text-[13px] font-medium text-devr-elements-textPrimary"
                    >
                      Token
                    </label>
                    <input
                      {...field('token')}
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={hasSavedToken(initialConfig) ? 'Saved. Leave empty to keep it' : undefined}
                      className={classNames(inputClass, 'mt-1.5')}
                    />
                    <FieldError id={`${id}-token-error`} message={errors.token} />
                  </div>
                  <div>
                    <label
                      htmlFor={`${id}-authHeader`}
                      className="block text-[13px] font-medium text-devr-elements-textPrimary"
                    >
                      Header name
                    </label>
                    <input
                      {...field('authHeader')}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={DEFAULT_AUTH_HEADER}
                      className={classNames(inputClass, 'mt-1.5')}
                    />
                    <p className="mt-1.5 text-[12.5px] text-devr-elements-textSecondary">
                      With Authorization, the token is sent as “Bearer &lt;token&gt;”.
                    </p>
                    <FieldError id={`${id}-authHeader-error`} message={errors.authHeader} />
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          <div className="mt-6 flex justify-end gap-2">
            <button type="button" className={secondaryButton} onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className={primaryButton} disabled={saving}>
              {saving ? 'Connecting…' : editingName ? 'Save' : 'Add connector'}
            </button>
          </div>
        </form>
      </Dialog>
    </DialogRoot>
  );
}
