/*
 * Pure helpers for the app host (kept separate so they can be unit tested).
 */

import { mountPath, parseAppPath } from './app-address.mjs';

// Addresses of apps (both modes) live in app-address.mjs, shared with the Studio.
export { DEV_PREFIX, mountPath, parseAppPath } from './app-address.mjs';

/**
 * Shared origin only: apps built with absolute asset URLs ("/assets/x.js",
 * "/static/...") request them from the host root. The Referer tells us which
 * app asked. (With its own origin an app's "/" is its own.)
 */
export function appFromReferer(referer, host) {
  if (!referer) {
    return null;
  }

  try {
    const url = new URL(referer);

    if (host && url.host !== host) {
      return null;
    }

    const parsed = parseAppPath(url.pathname);

    return parsed ? { env: parsed.env, slug: parsed.slug } : null;
  } catch {
    return null;
  }
}

/** SPA routes ("/orders/42") fall back to index.html; missing assets stay 404. */
export function isSpaRoute(filePath, accept) {
  const last = filePath.split('/').pop() ?? '';
  return !last.includes('.') || (accept ?? '').includes('text/html');
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

export const DEVR_HOME = 'https://github.com/devr-it/devr';

/**
 * The "Made with Devr" badge: a small pill in the bottom-left corner that
 * links to Devr (and to the app's remix page when its owner allows remixes).
 * It lives in a shadow root so the app's CSS can't restyle it and its CSS can't
 * touch the app, follows the visitor's light or dark setting, shrinks to the
 * mark on narrow screens, and can be closed (remembered per app in this browser).
 * Workspace admins can turn it off for every app.
 */
export function madeWithBadge({ slug, studioOrigin = '', remixable = false }) {
  const home = studioOrigin ? `${studioOrigin}/welcome` : DEVR_HOME;
  const remix = studioOrigin && remixable ? `${studioOrigin}/remix/${slug}` : '';
  const mark =
    '<svg viewBox="0 0 64 64" width="16" height="16" aria-hidden="true"><rect width="64" height="64" rx="15" fill="currentColor"/><g fill="var(--bg)"><path fill-rule="evenodd" d="M32 22.5a14.5 14.5 0 1 0 0 29a14.5 14.5 0 1 0 0-29Zm0 7a7.5 7.5 0 1 1 0 15a7.5 7.5 0 1 1 0-15Z"/><rect x="39.5" y="12" width="7" height="39.5" rx="3.5"/><circle cx="19.5" cy="17.5" r="3.5" fill-opacity=".5"/></g></svg>';
  const css =
    ':host{all:initial}' +
    '.b{--bg:#fff;--fg:#111;--mute:#6e6e73;--line:rgba(0,0,0,.1);display:inline-flex;align-items:center;gap:2px;' +
    "font:500 12px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;background:var(--bg);color:var(--fg);" +
    'border:1px solid var(--line);border-radius:999px;padding:3px;box-shadow:0 4px 14px rgba(0,0,0,.12);opacity:.94}' +
    '@media (prefers-color-scheme:dark){.b{--bg:#1c1c1e;--fg:#f5f5f7;--mute:#a1a1a6;--line:rgba(255,255,255,.14)}}' +
    'a,button{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:999px;color:inherit;' +
    'text-decoration:none;background:none;border:0;font:inherit;cursor:pointer}' +
    'a:hover,button:hover{background:var(--line)}' +
    'a:focus-visible,button:focus-visible{outline:2px solid #0a84ff;outline-offset:1px}' +
    '.r{color:var(--mute);border-left:1px solid var(--line);border-radius:0 999px 999px 0}' +
    'button{width:24px;padding:0;justify-content:center;color:var(--mute);font-size:15px}' +
    '@media (max-width:480px){.t,.r{display:none}}' +
    '@media print{.b{display:none}}';
  const inner =
    `<style>${css}</style><div class="b" role="complementary" aria-label="Made with Devr">` +
    `<a href="${escapeHtml(home)}" target="_blank" rel="noopener">${mark}<span class="t">Made with Devr</span></a>` +
    (remix ? `<a class="r" href="${escapeHtml(remix)}" target="_blank" rel="noopener">Remix</a>` : '') +
    '<button type="button" aria-label="Hide the Made with Devr badge">\u00d7</button></div>';
  const key = `devr_badge_hidden:${slug}`;
  const script =
    '(function(){var k=' +
    JSON.stringify(key) +
    ';try{if(localStorage.getItem(k))return}catch(e){}' +
    'function show(){if(document.getElementById("__devr_made_with"))return;var h=document.createElement("div");' +
    'h.id="__devr_made_with";h.style.cssText="position:fixed;left:12px;bottom:12px;z-index:2147483646;margin:0;padding:0";' +
    'var r=h.attachShadow?h.attachShadow({mode:"open"}):h;r.innerHTML=' +
    JSON.stringify(inner) +
    ';r.querySelector("button").addEventListener("click",function(){h.remove();try{localStorage.setItem(k,"1")}catch(e){}});' +
    'document.body.appendChild(h)}' +
    'if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",show);else show()})();';

  return `<script data-devr-badge>${script.replace(/</g, '\\u003c')}</script>`;
}

/**
 * Adds <base href> so relative asset URLs and client-side routers work under the
 * app's mount path ("/" when the app has its own origin), plus a small runtime config, on dev a "Dev" badge, and the
 * "Made with Devr" badge when `madeWith` is given.
 */
export function injectIntoHtml(html, { env, slug, releaseNumber, madeWith = null, base = mountPath(env, slug) }) {
  const config = JSON.stringify({ app: slug, env, base, release: releaseNumber }).replace(/</g, '\\u003c');

  const head = [
    /<base\s/i.test(html) ? '' : `<base href="${escapeHtml(base)}">`,
    `<script>window.__STUDIO__=${config};</script>`,
  ].join('');

  const badge =
    env === 'dev'
      ? `<div id="__studio_dev_badge" style="position:fixed;right:12px;bottom:12px;z-index:2147483647;` +
        `font:600 11px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#fff;` +
        `background:rgba(200,71,31,.94);padding:6px 10px;border-radius:999px;` +
        `box-shadow:0 4px 12px rgba(0,0,0,.2);pointer-events:none">DEV · #${Number(releaseNumber) || 0}</div>`
      : '';

  let output = /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (match) => `${match}${head}`)
    : `${head}${html}`;

  const tail = `${madeWith ? madeWithBadge({ slug, ...madeWith }) : ''}${badge}`;

  if (tail) {
    output = /<\/body>/i.test(output) ? output.replace(/<\/body>/i, () => `${tail}</body>`) : `${output}${tail}`;
  }

  return output;
}

/** Hashed build assets never change for a given URL; everything else revalidates. */
export function cacheControlFor(filePath, contentType) {
  if (contentType.startsWith('text/html')) {
    return 'no-cache';
  }

  return /(^|\/)(assets|static)\/.+[.-][A-Za-z0-9_-]{8,}\.\w+$/.test(filePath)
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=0, must-revalidate';
}

/**
 * Headers for an app's HTML pages, in both modes. A page may only be framed
 * by Devr (thumbnails, previews), never by another app or site; no
 * plugins; <base> stays on this host.
 */
export function pageSecurityHeaders(studioOrigin) {
  const ancestors = studioOrigin ? studioOrigin : "'none'";

  return {
    'Content-Security-Policy': `frame-ancestors ${ancestors}; object-src 'none'; base-uri 'self'`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
}
