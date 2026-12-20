import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APIKeyManager } from './APIKeyManager';
import type { ProviderInfo } from '~/types/model';

const provider = (name: string) => ({ name, staticModels: [], getApiKeyLink: 'https://keys.example' }) as ProviderInfo;

describe('APIKeyManager', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => Response.json({ isSet: url.includes('ServerKeyed') })),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows a typed key as set and does not save anything just by opening', async () => {
    const setApiKey = vi.fn();
    render(<APIKeyManager provider={provider('Typed')} apiKey="sk" setApiKey={setApiKey} />);
    await act(async () => undefined);

    expect(screen.getByText('Set via UI')).toBeInTheDocument();
    expect(screen.queryByTitle('Get API Key')).not.toBeInTheDocument();
    expect(setApiKey).not.toHaveBeenCalled();
  });

  it('reports a key the server already has', async () => {
    render(<APIKeyManager provider={provider('ServerKeyed')} apiKey="" setApiKey={vi.fn()} />);

    expect(await screen.findByText('Set via environment variable')).toBeInTheDocument();
  });

  it('saves a trimmed key with Enter, and cancel keeps the old one', async () => {
    const setApiKey = vi.fn();
    render(<APIKeyManager provider={provider('Missing')} apiKey="" setApiKey={setApiKey} />);
    await act(async () => undefined);

    expect(screen.getByText(/No key yet/)).toBeInTheDocument();
    expect(screen.getByTitle('Get API Key')).toHaveAttribute('href', 'https://keys.example');

    fireEvent.click(screen.getByTitle('Edit API Key'));
    fireEvent.change(screen.getByLabelText('Missing API key'), { target: { value: ' typed ' } });
    fireEvent.click(screen.getByTitle('Cancel'));
    expect(setApiKey).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle('Edit API Key'));
    fireEvent.change(screen.getByLabelText('Missing API key'), { target: { value: ' typed ' } });
    fireEvent.keyDown(screen.getByLabelText('Missing API key'), { key: 'Enter' });
    expect(setApiKey).toHaveBeenCalledExactlyOnceWith('typed');
    expect(screen.queryByLabelText('Missing API key')).not.toBeInTheDocument();
  });
});
