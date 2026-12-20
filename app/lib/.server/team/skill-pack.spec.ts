import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { fetchSkillPack, MAX_PACK_BYTES, readPackArchive, SkillPackError } from './skill-pack';

const RULES = 'Write less code. Delete what is not needed. Review before you ship anything at all.';

function skillMd(name: string, description: string) {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${RULES}\n`;
}

/** A codeload-style archive: everything under one "<repo>-<ref>/" folder. */
async function archive(files: Record<string, string>, top = 'ponytail-HEAD') {
  const zip = new JSZip();

  for (const [path, text] of Object.entries(files)) {
    zip.file(`${top}/${path}`, text);
  }

  return zip.generateAsync({ type: 'arraybuffer' });
}

function zipResponse(body: ArrayBuffer | ReadableStream<Uint8Array>, headers: Record<string, string> = {}) {
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/zip', ...headers } });
}

const PONYTAIL = {
  LICENSE: 'MIT License',
  'README.md': '# Ponytail\n\nA rule set for lazy senior developers, with plenty of text in it.',
  'skills/ponytail/SKILL.md': skillMd('ponytail', 'Write less code.'),
  'skills/ponytail/references/checklist.md': '# Checklist\n\n- Is there a smaller change?',
  'skills/ponytail-review/SKILL.md': skillMd('ponytail-review', 'Review a change.'),
  '.openclaw/skills/ponytail/SKILL.md': skillMd('ponytail', 'The same skill, for another agent.'),
};

describe('fetchSkillPack', () => {
  it('downloads only from codeload.github.com and turns the archive into marked skills', async () => {
    const fetch = vi.fn(async () => zipResponse(await archive(PONYTAIL)));

    const pack = await fetchSkillPack('https://github.com/DietrichGebert/ponytail', { fetch, resolve: null });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe(
      'https://codeload.github.com/DietrichGebert/ponytail/zip/HEAD',
    );
    expect(pack.label).toBe('DietrichGebert/ponytail');
    expect(pack.license).toBe('LICENSE');

    // One copy per name (the one outside hidden folders), README is not a skill.
    expect(pack.skills.map((skill) => [skill.name, skill.source])).toEqual([
      ['ponytail', 'skills/ponytail/SKILL.md'],
      ['ponytail-review', 'skills/ponytail-review/SKILL.md'],
    ]);
    expect(pack.skills[0].description).toBe('Write less code. · From github.com/DietrichGebert/ponytail (LICENSE)');
    expect(pack.skills[0].tags).toEqual(['github', 'ponytail']);
    expect(pack.skills[0].instructions).toContain('## Reference: references/checklist.md');
  });

  it('reads one folder of a branch', async () => {
    const fetch = vi.fn(async () => zipResponse(await archive(PONYTAIL, 'ponytail-dev')));

    const pack = await fetchSkillPack('DietrichGebert/ponytail/tree/dev/skills/ponytail-review', {
      fetch,
      resolve: null,
    });

    expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe(
      'https://codeload.github.com/DietrichGebert/ponytail/zip/dev',
    );
    expect(pack.skills.map((skill) => skill.name)).toEqual(['ponytail-review']);
  });

  it('never calls anything for links to other hosts', async () => {
    const fetch = vi.fn();

    for (const link of [
      'https://evil.com/a/b',
      'http://169.254.169.254/latest/meta-data',
      'https://github.com.evil.com/a/b',
    ]) {
      await expect(fetchSkillPack(link, { fetch, resolve: null })).rejects.toBeInstanceOf(SkillPackError);
    }

    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not follow redirects, so it cannot be bounced to another host', async () => {
    const fetch = vi.fn(
      async () => new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/latest/meta-data' } }),
    );

    await expect(fetchSkillPack('a/b', { fetch, resolve: null })).rejects.toThrow(/redirect/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('refuses codeload when it resolves to a private address', async () => {
    const fetch = vi.fn();

    await expect(fetchSkillPack('a/b', { fetch, resolve: async () => ['10.0.0.5'] })).rejects.toBeInstanceOf(
      SkillPackError,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses archives over the size limit, declared or streamed', async () => {
    const declared = vi.fn(async () =>
      zipResponse(new ArrayBuffer(8), { 'Content-Length': String(MAX_PACK_BYTES + 1) }),
    );
    await expect(fetchSkillPack('a/b', { fetch: declared, resolve: null })).rejects.toMatchObject({ status: 413 });

    const chunk = new Uint8Array(1024 * 1024);

    let sent = 0;

    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });

    await expect(
      fetchSkillPack('a/b', { fetch: vi.fn(async () => zipResponse(endless)), resolve: null }),
    ).rejects.toMatchObject({ status: 413 });
    expect(sent).toBeLessThanOrEqual(MAX_PACK_BYTES + 2 * chunk.byteLength);
  });

  it('explains a missing repository and one without skills', async () => {
    await expect(
      fetchSkillPack('a/missing', {
        fetch: vi.fn(async () => new Response('Not Found', { status: 404 })),
        resolve: null,
      }),
    ).rejects.toMatchObject({ status: 404, message: expect.stringMatching(/not found/) });

    const docsOnly = vi.fn(async () =>
      zipResponse(await archive({ 'README.md': '# Docs\n\nJust documentation here, nothing else.' })),
    );
    await expect(fetchSkillPack('a/docs', { fetch: docsOnly, resolve: null })).rejects.toThrow(/No skills/);
  });

  it('gives up after the time limit', async () => {
    const fetch = vi.fn(async () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    });

    await expect(fetchSkillPack('a/b', { fetch, resolve: null })).rejects.toMatchObject({ status: 504 });
  });
});

describe('readPackArchive', () => {
  it('keeps only markdown under the folder and finds the license at the top', async () => {
    const { files, license } = await readPackArchive(
      await archive({
        'COPYING.txt': 'GPL',
        'docs/LICENSE': 'not the top one',
        'skills/a/SKILL.md': skillMd('a', 'A.'),
        'skills/a/logo.png': 'binary',
        'other/b/SKILL.md': skillMd('b', 'B.'),
      }),
      'skills',
    );

    expect(license).toBe('COPYING.txt');
    expect(files.map((file) => file.path)).toEqual(['a/SKILL.md']);
  });

  it('refuses something that is not a ZIP', async () => {
    await expect(readPackArchive(new TextEncoder().encode('<html>').buffer as ArrayBuffer)).rejects.toMatchObject({
      status: 502,
    });
  });
});
