import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { rank, slimFiles } from './slim-upload';

async function zipFile(entries: Record<string, number | string>, name = 'brand.zip') {
  const zip = new JSZip();

  for (const [path, content] of Object.entries(entries)) {
    zip.file(path, typeof content === 'string' ? content : new Uint8Array(content).fill(7));
  }

  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });

  return new File([bytes as BlobPart], name, { type: 'application/zip' });
}

describe('slimFiles', () => {
  it('leaves uploads under the budget untouched', async () => {
    const file = new File(['a'], 'notes.md');
    expect(await slimFiles([file], 1024)).toEqual({ files: [file], notes: [] });
  });

  it('keeps styles, tokens and logos from a large ZIP and drops big photos', async () => {
    const file = await zipFile({
      'tokens/colors.css': ':root{--primary:#0B5FD6}',
      'guidelines/README.md': '# Brand',
      'assets/logos/wordmark.png': 2000,
      'assets/photography/van.jpg': 2_500_000,
      'uploads/profile.pdf': 3_000_000,
    });

    const { files, notes } = await slimFiles([file], 4 * 1024 * 1024);
    const zip = await JSZip.loadAsync(await files[0].arrayBuffer());
    const names = Object.keys(zip.files);

    expect(files[0].size).toBeLessThan(4 * 1024 * 1024);
    expect(names).toEqual(
      expect.arrayContaining(['tokens/colors.css', 'guidelines/README.md', 'assets/logos/wordmark.png']),
    );
    expect(names).not.toContain('assets/photography/van.jpg');
    expect(notes[0]).toMatch(/trimmed/);
  });

  it('ranks logos before brand files before the rest', () => {
    expect(rank('assets/logos/a.png')).toBeLessThan(rank('assets/brand/bg.png'));
    expect(rank('assets/brand/bg.png')).toBeLessThan(rank('photos/van.jpg'));
  });
});
