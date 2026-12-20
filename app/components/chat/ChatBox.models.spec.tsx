import { render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatBox } from './ChatBox';

/*
 * The composer's model menu ("Auto") in both editions. Devr Cloud runs AI on the platform's keys
 * and Devr always picks the model, so there is no model, service or key to choose; Community
 * keeps the menu.
 */

const nothing = vi.hoisted(() => () => null);
const team = vi.hoisted(() => ({ value: null as null | { platformKeysOnly: boolean; providers: string[] } }));

vi.mock('remix-utils/client-only', () => ({ ClientOnly: ({ children }: { children: () => unknown }) => children() }));
vi.mock('~/components/chat/AttachmentMenu', () => ({ AttachmentMenu: nothing }));
vi.mock('~/components/chat/TerminalContextAttachments', () => ({ TerminalContextAttachments: nothing }));
vi.mock('~/components/chat/ToolAccessMenu', () => ({ ToolAccessMenu: nothing }));
vi.mock('~/lib/stores/workspace/workbench', () => ({ workbenchStore: Object.create(null) }));
vi.mock('./ModelMenu', () => ({ ModelMenu: () => <button type="button">Model menu</button> }));
vi.mock('./ModelSettingsPanel', () => ({ ModelSettingsPanel: () => <p>Model and key settings</p> }));
vi.mock('~/lib/hooks/useTeamDefaults', () => ({ useTeamDefaults: () => team.value }));

const idle = () => undefined;

const props = {
  chatStarted: true,
  isStreaming: false,
  isListening: false,
  qrModalOpen: false,
  isModelSettingsCollapsed: true,
  setIsModelSettingsCollapsed: idle,
  provider: undefined,
  providerList: [],
  modelList: [],
  apiKeys: {},
  isModelLoading: undefined,
  onApiKeysChange: idle,
  input: '',
  handleInputChange: idle,
  handlePaste: idle,
  textareaRef: undefined,
  TEXTAREA_MIN_HEIGHT: 44,
  TEXTAREA_MAX_HEIGHT: 240,
  uploadedFiles: [],
  imageDataList: [],
  handleSendMessage: idle,
  startListening: idle,
  stopListening: idle,
  handleFileUpload: idle,
  setQrModalOpen: idle,
} as unknown as ComponentProps<typeof ChatBox>;

beforeEach(() => {
  team.value = null;

  // A team loads its Hub library for @-mentions; nothing here needs it.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ items: [] })),
  );
});

describe('the composer’s model choice', () => {
  it('is not there in Devr Cloud: Devr picks the model', () => {
    team.value = { platformKeysOnly: true, providers: ['OpenRouter'] };
    render(<ChatBox {...props} />);

    expect(screen.queryByRole('button', { name: 'Model menu' })).toBeNull();
    expect(screen.queryByText('Model and key settings')).toBeNull();
  });

  it('stays in Community, with a team', () => {
    team.value = { platformKeysOnly: false, providers: ['OpenRouter'] };
    render(<ChatBox {...props} />);

    expect(screen.getByRole('button', { name: 'Model menu' })).toBeTruthy();
  });

  it('stays in Community, on one’s own', () => {
    render(<ChatBox {...props} />);

    expect(screen.getByRole('button', { name: 'Model menu' })).toBeTruthy();
    expect(screen.getByText('Model and key settings')).toBeTruthy();
  });
});
