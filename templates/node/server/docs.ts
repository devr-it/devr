/*
 * The public /docs page: a small, self-contained API reference rendered from
 * the OpenAPI spec, with a "Try it" form per endpoint. No CDN, works offline.
 */
export function docsPage(specUrl: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>API reference</title>
<style>
  :root { color-scheme: light dark; --bg:#f7f7f8; --card:#fff; --text:#18181b; --muted:#71717a; --line:#e4e4e7; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0b0b0d; --card:#17171a; --text:#f4f4f5; --muted:#a1a1aa; --line:#27272a; } }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.5 -apple-system,'Segoe UI',system-ui,sans-serif; background:var(--bg); color:var(--text); }
  main { max-width:920px; margin:0 auto; padding:40px 20px 80px; }
  h1 { font-size:26px; margin:0 0 4px; letter-spacing:-0.02em; }
  h2 { font-size:13px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); margin:32px 0 8px; }
  p.lead { color:var(--muted); margin:0 0 8px; }
  details { background:var(--card); border:1px solid var(--line); border-radius:10px; margin:8px 0; }
  summary { cursor:pointer; padding:10px 14px; display:flex; gap:10px; align-items:center; list-style:none; }
  summary::-webkit-details-marker { display:none; }
  .m { font:600 11px ui-monospace,monospace; padding:2px 8px; border-radius:6px; min-width:58px; text-align:center; color:#fff; }
  .get{background:#2563eb}.post{background:#16a34a}.patch,.put{background:#d97706}.delete{background:#dc2626}
  code, pre, textarea, input { font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace; }
  .body { padding:0 14px 14px; border-top:1px solid var(--line); }
  pre { background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:10px; overflow:auto; margin:6px 0; }
  textarea, input { width:100%; background:var(--bg); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:8px; }
  textarea { min-height:90px; }
  button { margin-top:8px; background:var(--text); color:var(--bg); border:0; border-radius:8px; padding:7px 14px; cursor:pointer; font-weight:600; }
  .muted { color:var(--muted); }
  label { display:block; margin-top:10px; font-weight:600; }
</style>
</head>
<body>
<main>
  <h1 id="title">API reference</h1>
  <p class="lead" id="desc"></p>
  <p class="muted">OpenAPI spec: <a href="${specUrl}">${specUrl}</a></p>
  <div id="ops"><p class="muted">Loading…</p></div>
</main>
<script>
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[ch]);
let spec;
const deref = (schema) => schema && schema.$ref ? spec.components.schemas[schema.$ref.split('/').pop()] : schema;
function example(schema) {
  schema = deref(schema) || {};
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (schema.type === 'object') return Object.fromEntries(Object.entries(schema.properties || {}).map(([k, v]) => [k, example(v)]));
  if (schema.type === 'array') return [example(schema.items)];
  if (schema.type === 'integer' || schema.type === 'number') return 0;
  if (schema.type === 'boolean') return false;
  return '';
}
const show = (schema) => '<pre>' + esc(JSON.stringify(deref(schema), null, 2)) + '</pre>';
async function send(form, method, path) {
  const data = new FormData(form);
  let url = path.replace(/\\{(\\w+)\\}/g, (_, name) => encodeURIComponent(data.get('p:' + name) || ''));
  const init = { method: method.toUpperCase(), headers: {} };
  if (data.has('body')) { init.body = data.get('body'); init.headers['Content-Type'] = 'application/json'; }
  const out = form.querySelector('.out');
  out.textContent = 'Sending…';
  try {
    const res = await fetch(url, init);
    const text = await res.text();
    let shown = text;
    try { shown = JSON.stringify(JSON.parse(text), null, 2); } catch {}
    out.textContent = res.status + ' ' + res.statusText + '\\n\\n' + shown;
  } catch (error) { out.textContent = String(error); }
}
fetch(${JSON.stringify(specUrl)}).then((r) => r.json()).then((s) => {
  spec = s;
  document.getElementById('title').textContent = s.info.title;
  document.getElementById('desc').textContent = s.info.description || '';
  const groups = {};
  for (const [path, item] of Object.entries(s.paths || {})) for (const [method, op] of Object.entries(item)) {
    (groups[(op.tags || ['Other'])[0]] ||= []).push({ path, method, op });
  }
  const html = Object.entries(groups).map(([tag, ops]) => '<h2>' + esc(tag) + '</h2>' + ops.map(({ path, method, op }) => {
    const params = (op.parameters || []).filter((p) => p.in === 'path');
    const body = op.requestBody && op.requestBody.content['application/json'];
    const responses = Object.entries(op.responses || {}).map(([code, r]) =>
      '<div><b>' + esc(code) + '</b> <span class="muted">' + esc(r.description) + '</span>' +
      (r.content ? show(r.content['application/json'].schema) : '') + '</div>').join('');
    return '<details><summary><span class="m ' + method + '">' + method.toUpperCase() + '</span><code>' + esc(path) +
      '</code><span class="muted">' + esc(op.summary) + '</span></summary><div class="body">' +
      (body ? '<label>Request body</label>' + show(body.schema) : '') +
      '<label>Responses</label>' + responses +
      '<form onsubmit="event.preventDefault(); send(this, ' + esc(JSON.stringify(method)) + ', ' + esc(JSON.stringify(path)) + ')">' +
      '<label>Try it</label>' +
      params.map((p) => '<input name="p:' + esc(p.name) + '" placeholder="' + esc(p.name) + '" />').join('') +
      (body ? '<textarea name="body">' + esc(JSON.stringify(example(body.schema), null, 2)) + '</textarea>' : '') +
      '<button>Send</button><pre class="out muted"></pre></form></div></details>';
  }).join('')).join('');
  document.getElementById('ops').innerHTML = html || '<p class="muted">No endpoints yet.</p>';
}).catch(() => { document.getElementById('ops').innerHTML = '<p class="muted">Could not load the spec.</p>'; });
</script>
</body>
</html>`;
}
