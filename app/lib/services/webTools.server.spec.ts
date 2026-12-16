import { promises as dnsPromises } from 'node:dns';
import fc from 'fast-check';
import { afterEach, beforeEach, describe as group, expect as want, it as check, vi } from 'vitest';
import { webFetch, webSearch } from './webTools.server';

const PUBLIC_IP = '93.184.216.34';

/** Pretends every host name resolves to `address`, so no test touches real DNS. */
function resolveEverythingTo(address: string) {
  return vi.spyOn(dnsPromises, 'lookup').mockResolvedValue([{ address, family: 4 }] as never);
}

function installFetch(handler: (url: URL) => Response) {
  const spy = vi.fn(async (input: URL | string) => handler(new URL(String(input))));
  vi.stubGlobal('fetch', spy);

  return spy;
}

const hop = (status: number, where: string) => new Response(null, { status, headers: { Location: where } });

const htmlPage = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });

const oneHit = (href: string, title: string, snippet = 'about it') =>
  `<div class="result results_links"><a class="result__a" href="${href}">${title}</a>` +
  `<a class="result__snippet" href="${href}">${snippet}</a></div>`;

beforeEach(() => {
  resolveEverythingTo(PUBLIC_IP);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

group('webSearch', () => {
  check('walks redirect chains of any 3xx kind up to four hops and gives up after that (property)', async () => {
    const statuses = fc.array(fc.constantFrom(301, 302, 303, 307, 308), { maxLength: 7 });
    const words = fc.stringMatching(/^[a-z][a-z0-9 ]{0,20}[a-z0-9]$/);

    await fc.assert(
      fc.asyncProperty(words, statuses, async (terms, chain) => {
        let served = 0;

        const calls = installFetch(() => {
          if (served < chain.length) {
            const status = chain[served];
            served += 1;

            return hop(status, `/html/?hop=${served}`);
          }

          return htmlPage(oneHit('https://docs.example.org/guide', 'The guide'));
        });

        const outcome = webSearch(terms);

        if (chain.length >= 5) {
          await want(outcome).rejects.toThrow('redirected too many times');
          want(calls.mock.calls).toHaveLength(5);
        } else {
          const hits = await outcome;
          want(hits).toHaveLength(1);
          want(hits[0]).toMatchObject({ url: 'https://docs.example.org/guide', title: 'The guide' });
          want(calls.mock.calls).toHaveLength(chain.length + 1);
        }

        const requested = calls.mock.calls.map(([input]) => new URL(String(input)));
        want(requested[0].searchParams.get('q')).toBe(terms.trim());
        want(requested.slice(1).map((url) => url.searchParams.get('hop'))).toStrictEqual(
          Array.from({ length: Math.min(chain.length, 4) }, (_, n) => `${n + 1}`),
        );
      }),
      {
        numRuns: 30,
        examples: [
          ['four hops', [308, 307, 303, 302]],
          ['five hops', [301, 301, 301, 301, 301]],
        ],
      },
    );
  });

  check('unwraps the engine link wrapper, drops private targets and honours the limit', async () => {
    const page = [
      oneHit('//duckduckgo.com/l/?uddg=https%3A%2F%2Fnews.example.net%2Fstory', 'Wrapped story', 'the &amp; snippet'),
      oneHit('http://192.168.1.10/router', 'Private box'),
      oneHit('https://a.example.com/', 'First plain'),
      oneHit('https://b.example.com/', 'Second plain'),
    ].join('\n');
    installFetch(() => htmlPage(page));

    const hits = await webSearch('stories', 2);

    want(hits).toStrictEqual([
      { title: 'Wrapped story', url: 'https://news.example.net/story', snippet: 'the & snippet' },
      { title: 'First plain', url: 'https://a.example.com/', snippet: 'about it' },
    ]);
  });

  check('rejects empty or oversized queries without any request', async () => {
    const calls = installFetch(() => htmlPage(''));

    await want(webSearch('   ')).rejects.toThrow('between 1 and 500');
    await want(webSearch('x'.repeat(501))).rejects.toThrow('between 1 and 500');
    want(calls).not.toHaveBeenCalled();
  });

  check('tells a bot challenge, an honest empty page and an unreadable page apart', async () => {
    installFetch(() => htmlPage('<form id="challenge-form">prove you are human</form>'));
    await want(webSearch('cats')).rejects.toThrow('search challenge');

    installFetch(() => htmlPage('<div class="no-results">Nothing here</div>'));
    await want(webSearch('cats')).resolves.toStrictEqual([]);

    installFetch(() => htmlPage('<p>totally different layout</p>'));
    await want(webSearch('cats')).rejects.toThrow('no readable results');
  });

  check('refuses a redirect that leaves the search engine', async () => {
    installFetch(() => hop(302, 'https://elsewhere.example.com/html/'));

    await want(webSearch('cats')).rejects.toThrow('unsupported search host');
  });
});

group('webFetch', () => {
  check('blocks loopback, link-local, internal and non-web addresses before any request', async () => {
    const calls = installFetch(() => htmlPage('never'));

    const blocked = [
      'http://localhost:5173/',
      'http://127.0.0.1:8080/',
      'http://[::1]:3000/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.1.2.3/',
      'http://service.railway.internal/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://printer/',
      'file:///etc/hosts',
      'ftp://files.example.com/',
    ];

    for (const address of blocked) {
      await want(webFetch(address), address).rejects.toThrow(/public|web address/i);
    }

    want(calls).not.toHaveBeenCalled();
  });

  check('blocks a public-looking name whose DNS answer is private', async () => {
    vi.mocked(dnsPromises.lookup).mockResolvedValue([{ address: '10.20.30.40', family: 4 }] as never);

    const calls = installFetch(() => htmlPage('never'));

    await want(webFetch('https://sneaky.example.com/')).rejects.toThrow(/public/i);
    want(calls).not.toHaveBeenCalled();
  });

  check('stops at a redirect pointing into a private network', async () => {
    const calls = installFetch(() => hop(301, 'http://172.16.0.9/secrets'));

    await want(webFetch(`https://${PUBLIC_IP}/start`)).rejects.toThrow(/public/i);
    want(calls).toHaveBeenCalledOnce();
  });

  check('returns title, description and readable text without page chrome', async () => {
    installFetch((url) =>
      url.pathname === '/old'
        ? hop(301, '/new')
        : htmlPage(
            '<html><head><title>Release notes</title><meta content="What changed" name="description">' +
              '<style>.x{}</style></head><body><nav>Menu</nav><h1>Version 2</h1><p>Faster builds.</p>' +
              '<script>track()</script><footer>legal</footer></body></html>',
          ),
    );

    const page = await webFetch('https://notes.example.com/old');

    want(page).toStrictEqual({
      title: 'Release notes',
      description: 'What changed',
      content: 'Release notes Version 2 Faster builds.',
      sourceUrl: 'https://notes.example.com/old',
      finalUrl: 'https://notes.example.com/new',
      truncated: false,
    });
  });

  check('explains rate limits, HTTP errors, binary content and oversized pages', async () => {
    installFetch(() => new Response('slow down', { status: 429 }));
    await want(webFetch('https://x.example.com/')).rejects.toThrow('rate limited');

    installFetch(() => new Response('gone', { status: 404, statusText: 'Not Found' }));
    await want(webFetch('https://x.example.com/')).rejects.toThrow('404 Not Found');

    installFetch(() => new Response('PNG', { headers: { 'Content-Type': 'image/png' } }));
    await want(webFetch('https://x.example.com/')).rejects.toThrow('HTML or text');

    installFetch(() => new Response('big', { headers: { 'Content-Type': 'text/plain', 'Content-Length': '2000000' } }));
    await want(webFetch('https://x.example.com/')).rejects.toThrow('1 MB');
  });

  check('clips long text and flags the result as truncated', async () => {
    installFetch(() => new Response('word '.repeat(4_000), { headers: { 'Content-Type': 'text/plain' } }));

    const page = await webFetch('https://long.example.com/');

    want(page.truncated).toBe(true);
    want(page.content.endsWith('...')).toBe(true);
    want(page.content.length).toBe(8_003);
  });
});
