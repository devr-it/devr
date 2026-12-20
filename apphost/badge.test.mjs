import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHost } from './host.mjs';
import { injectIntoHtml, madeWithBadge } from './lib.mjs';

const PAGE = '<!doctype html><html><head><title>x</title></head><body><div id="root"></div></body></html>';

test('the badge links home, adds Remix only for remixable apps, and can be closed', () => {
  const plain = madeWithBadge({ slug: 'orders', studioOrigin: 'https://studio.example.com' });
  assert.match(plain, /https:\/\/studio\.example\.com\/welcome/);
  assert.doesNotMatch(plain, /\/remix\//);
  assert.match(plain, /Hide the Made with Devr badge/);
  assert.match(plain, /prefers-color-scheme:dark/);
  assert.match(plain, /attachShadow/);

  const remix = madeWithBadge({ slug: 'orders', studioOrigin: 'https://studio.example.com', remixable: true });
  assert.match(remix, /https:\/\/studio\.example\.com\/remix\/orders/);

  // Without a Studio address there is no remix page to link to.
  const bare = madeWithBadge({ slug: 'orders', remixable: true });
  assert.doesNotMatch(bare, /\/remix\//);
  assert.match(bare, /github\.com\/devr-it\/devr/);
});

test('the badge script never closes its own script tag early', () => {
  const html = madeWithBadge({ slug: 'orders', studioOrigin: 'https://studio.example.com', remixable: true });
  const body = html.slice('<script data-devr-badge>'.length, -'</script>'.length);
  assert.doesNotMatch(body, /<\//);
  assert.doesNotThrow(() => new Function(body));
});

test('injectIntoHtml adds the badge only when asked, before the dev badge', () => {
  assert.doesNotMatch(injectIntoHtml(PAGE, { env: 'prod', slug: 'orders', releaseNumber: 1 }), /data-devr-badge/);

  const dev = injectIntoHtml(PAGE, { env: 'dev', slug: 'orders', releaseNumber: 2, madeWith: { studioOrigin: '' } });
  assert.match(dev, /data-devr-badge[\s\S]*__studio_dev_badge[\s\S]*<\/body>/);
});

/** A stand-in for the postgres client: answers by the query text. */
function fakeSql({ badge, remixable, missingPrefsTable = false }) {
  const release = { release_id: 'r1', number: 4 };

  return (strings) => {
    const query = strings.join('?');

    if (query.includes('from workspace_prefs')) {
      if (missingPrefsTable) {
        return Promise.reject(Object.assign(new Error('missing'), { code: '42P01' }));
      }

      return Promise.resolve(badge === undefined ? [] : [{ made_with_badge: badge }]);
    }

    if (query.includes('select remixable from studio_apps')) {
      return Promise.resolve([{ remixable }]);
    }

    if (query.includes('join studio_app_envs')) {
      return Promise.resolve([release]);
    }

    if (query.includes('from studio_app_files')) {
      return Promise.resolve([{ content_type: 'text/html; charset=utf-8', content: Buffer.from(PAGE) }]);
    }

    return Promise.resolve([]);
  };
}

async function get(host, path) {
  return new Promise((resolve) => {
    const res = {
      headersSent: false,
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers;
      },
      end(body) {
        resolve({ status: this.status, body: body ? String(body) : '' });
      },
    };

    void host({ method: 'GET', url: path, headers: { accept: 'text/html', host: 'apps.test' } }, res);
  });
}

test('published pages follow the workspace badge setting', async () => {
  const on = createHost(fakeSql({ badge: true, remixable: true }), { studioOrigin: 'https://studio.example.com' });
  const shown = await get(on, '/orders/');
  assert.equal(shown.status, 200);
  assert.match(shown.body, /data-devr-badge/);
  assert.match(shown.body, /\/remix\/orders/);

  const off = createHost(fakeSql({ badge: false, remixable: true }), { studioOrigin: 'https://studio.example.com' });
  assert.doesNotMatch((await get(off, '/orders/')).body, /data-devr-badge/);

  // No setting saved yet, or a database from before the setting: on by default.
  assert.match((await get(createHost(fakeSql({ remixable: false })), '/orders/')).body, /data-devr-badge/);
  const legacy = createHost(fakeSql({ missingPrefsTable: true, remixable: false }));
  assert.match((await get(legacy, '/orders/')).body, /data-devr-badge/);
});
