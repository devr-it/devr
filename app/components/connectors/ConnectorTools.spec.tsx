import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ConnectorTools, toolDescription, toolParameters } from './ConnectorTools';
import { useMCPStore } from '~/lib/stores/integrations/mcp';

const searchTool = {
  description: 'Search the web',
  inputSchema: {
    jsonSchema: {
      properties: { query: { type: 'string', description: 'What to look for' }, limit: { type: 'number' } },
      required: ['query'],
    },
  },
} as never;

describe('tool details', () => {
  it('reads parameters from serialized JSON Schema, wrapped or not', () => {
    expect(toolParameters(searchTool)).toEqual([
      { name: 'query', type: 'string', description: 'What to look for', required: true },
      { name: 'limit', type: 'number', description: undefined, required: false },
    ]);
    expect(toolParameters({ inputSchema: { properties: { url: { type: 'string' } } } } as never)).toEqual([
      { name: 'url', type: 'string', description: undefined, required: false },
    ]);
    expect(toolParameters({} as never)).toEqual([]);
  });

  it('only shows text descriptions', () => {
    expect(toolDescription(searchTool)).toBe('Search the web');
    expect(toolDescription({ description: () => 'dynamic' } as never)).toBe('No description.');
  });
});

describe('ConnectorTools', () => {
  it('lists tools with a switch that turns each one off', () => {
    render(<ConnectorTools name="Search" server={{ status: 'available', tools: { search: searchTool } } as never} />);

    expect(screen.getByText('1 tool')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '2 inputs' }));
    expect(screen.getByText('query')).toBeTruthy();

    fireEvent.click(screen.getByRole('switch', { name: 'Let the AI use search' }));
    expect(useMCPStore.getState().settings.toolEnabled.search).toBe(false);
  });

  it('shows why a connector cannot be reached', () => {
    render(<ConnectorTools name="Down" server={{ status: 'unavailable', error: 'Connection refused' } as never} />);

    expect(screen.getByText('Not reachable')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Connection refused');
  });
});
