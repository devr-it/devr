import { describe, expect, it } from 'vitest';
import { portChoices, selectedPort } from './port-menu';
import type { PreviewInfo } from '~/lib/stores/preview/previews';

const preview = (port: number) => ({ port, ready: true, baseUrl: `http://localhost:${port}` }) as PreviewInfo;

describe('port menu model', () => {
  it('orders rows by port and keeps each original position', () => {
    expect(portChoices([preview(5173), preview(3000), preview(8080)])).toEqual([
      { port: 3000, position: 1 },
      { port: 5173, position: 0 },
      { port: 8080, position: 2 },
    ]);
  });

  it('does not reorder the list it was given', () => {
    const list = [preview(9), preview(1)];
    portChoices(list);
    expect(list.map((item) => item.port)).toEqual([9, 1]);
  });

  it('reports the selected port only for a valid index', () => {
    const list = [preview(3000), preview(4000)];

    expect(selectedPort(list, 1)).toBe(4000);
    expect(selectedPort(list, -1)).toBeUndefined();
    expect(selectedPort(list, 2)).toBeUndefined();
    expect(selectedPort([], 0)).toBeUndefined();
  });
});
