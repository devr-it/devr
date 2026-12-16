import { randomBytes } from 'node:crypto';

/*
 * What a person sees in the preview when the app cannot be shown: one small page per situation,
 * with no outside files. The words are fixed here. Nothing from the request, and no address, id
 * or error text, is ever put into a page.
 */

/** `retry`: seconds before the page tries again (then slower each time); 0: trying again is no use. */
const PAGES = {
  starting: {
    title: 'Starting your app…',
    text: 'This takes a few seconds. The page opens on its own.',
    retry: 2,
  },
  not_running: {
    title: 'Your app isn’t running yet',
    text: 'It opens here as soon as it starts.',
    retry: 4,
  },
  busy: {
    title: 'All preview slots are busy',
    text: 'You’re in line. This page opens your app as soon as a slot is free.',
    retry: 8,
  },
  expired: {
    title: 'This preview link expired',
    text: 'Open the preview again from Devr.',
    retry: 0,
  },
  locked: {
    title: 'Open this preview from Devr',
    text: 'For your privacy, previews open only from the project in Devr.',
    retry: 0,
  },
  trouble: {
    title: 'Your app could not be opened',
    text: 'Devr is trying again.',
    retry: 6,
  },
};

const PAGE_FOR_CODE = {
  no_port: 'not_running',
  unreachable: 'not_running',
  at_capacity: 'busy',
  preview_expired: 'expired',
  preview_locked: 'locked',
  starting: 'starting',
};

/** True for a person opening a page (a tab or the preview frame), not an app's own fetch. */
export const wantsPage = (req) =>
  (req.method === 'GET' || req.method === 'HEAD') && /\btext\/html\b/i.test(String(req.headers.accept ?? ''));

const STYLE = `
:root{color-scheme:light dark;--bg:#fbfbfd;--ink:#1c1c1e;--soft:#6e6e73}
@media (prefers-color-scheme:dark){:root{--bg:#0b0b0d;--ink:#f5f5f7;--soft:#aeaeb2}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);
font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;text-align:center}
main{padding:24px;max-width:340px}h1{font-size:17px;font-weight:600;margin:0 0 6px}p{margin:0;color:var(--soft)}
.mark{width:28px;height:28px;margin:0 auto 18px;border-radius:50%;border:3px solid var(--ink);opacity:.9}
.busy .mark{border-right-color:transparent;animation:turn 1s linear infinite}
@keyframes turn{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.busy .mark{animation:none}}`;

/*
 * Tells the Studio around the frame which page this is (a fixed word), and reloads: sooner at
 * first, then up to every 30 seconds, and only while someone is looking.
 */
const script = (name, retry) => `
(function(){
try{if(parent!==window)parent.postMessage({type:'DEVR_PREVIEW_STATUS',status:${JSON.stringify(name)}},'*')}catch(e){}
var first=${retry};if(!first)return;
var key='__devr_retry',seen={n:0,at:0};
try{seen=JSON.parse(sessionStorage.getItem(key))||seen}catch(e){}
var n=Date.now()-seen.at<90000?seen.n+1:0;
try{sessionStorage.setItem(key,JSON.stringify({n:n,at:Date.now()}))}catch(e){}
var due=false;
function go(){if(document.hidden){due=true}else{location.reload()}}
document.addEventListener('visibilitychange',function(){if(due&&!document.hidden)location.reload()});
setTimeout(go,Math.min(30,first*Math.pow(1.4,n))*1000);
})();`;

/** Answers with the page for `code`; unknown codes get the general one. */
export function sendPage(req, res, status, code) {
  const name = PAGE_FOR_CODE[code] ?? 'trouble';
  const { title, text, retry } = PAGES[name];
  const nonce = randomBytes(16).toString('base64');

  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`,
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex',
    ...(retry ? { 'Retry-After': String(retry) } : {}),
  });

  if (req.method === 'HEAD') {
    return res.end();
  }

  return res.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>${retry ? `<noscript><meta http-equiv="refresh" content="${retry * 2}"></noscript>` : ''}
<style nonce="${nonce}">${STYLE}</style></head>
<body><main${retry ? ' class="busy"' : ''} role="status"><div class="mark" aria-hidden="true"></div>
<h1>${title}</h1><p>${text}</p></main>
<script nonce="${nonce}">${script(name, retry)}</script></body></html>`);
}
