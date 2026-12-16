import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModelSettingsPanel } from './ModelSettingsPanel';
import type { ProviderInfo } from '~/types/model';

/* "More settings" under the model menu asks for a personal key only where one applies: never in Devr Cloud. */

vi.mock('./ModelSelector', () => ({ ModelSelector: () => null }));
vi.mock('./APIKeyManager', () => ({ APIKeyManager: () => <div>Personal key entry</div> }));

const openAi = { name: 'OpenAI', staticModels: [] } as unknown as ProviderInfo;

const panel = (personalKeys?: boolean) =>
  render(
    <ModelSettingsPanel
      hidden={false}
      provider={openAi}
      providerList={[openAi]}
      modelList={[]}
      apiKeys={{}}
      onApiKeysChange={() => undefined}
      personalKeys={personalKeys}
    />,
  );

describe('ModelSettingsPanel', () => {
  it('Community: offers key entry for a service without a key', () => {
    panel();
    expect(screen.getByText('Personal key entry')).toBeTruthy();
  });

  it('Devr Cloud: no personal key entry', () => {
    panel(false);
    expect(screen.queryByText('Personal key entry')).toBeNull();
  });
});
