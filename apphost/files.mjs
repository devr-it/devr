import crypto from 'node:crypto';
import { access, canCreate, HttpError } from './rules.mjs';

/*
 * File storage for published apps: <mount>_api/files/...
 * Bytes live in Postgres (app_files), separate per app and per environment.
 * Rules come from the "files" section of studio.backend.json.
 *
 * All apps share the app host's origin, so an uploaded file must never run as
 * a page there: only raster images are shown in the browser (inline),
 * everything else downloads (attachment), and every response carries a
 * sandbox policy and nosniff.
 */

export const DEFAULT_MAX_MB = 10;
export const HARD_MAX_MB = 25;
export const DEFAULT_QUOTA_MB = 500;
const LINK_SECONDS = 3600;
const MAX_NAME = 160;

/** Shown in the browser (Content-Disposition: inline): raster images only, which cannot carry script. */
const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);

/*
 * Keep their real type, so <video>, <audio> and PDF viewers in the app work,
 * but are still downloads when opened directly (attachment) and sandboxed.
 * Everything else (HTML, SVG, JavaScript, XML ...) is served as
 * application/octet-stream.
 */
const TYPED_DOWNLOADS = new Set([
  'application/pdf',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'video/mp4',
  'video/webm',
  'video/ogg',
  'text/plain',
  'text/csv',
]);

/** The files section with defaults, or null when the app has no file storage. */
export function fileSettings(config) {
  const files = config?.files;

  if (!files) {
    return null;
  }

  return {
    read: Array.isArray(files.read) ? files.read : ['owner'],
    upload: Array.isArray(files.upload) ? files.upload : ['users'],
    delete: Array.isArray(files.delete) ? files.delete : ['owner'],
    allowPublic: files.public !== false,
    maxBytes: Math.min(HARD_MAX_MB, Math.max(1, Number(files.maxMB) || DEFAULT_MAX_MB)) * 1024 * 1024,
    types: Array.isArray(files.types) && files.types.length ? files.types : null,
  };
}

/** "image/*" style patterns. */
export function typeAllowed(type, patterns) {
  if (!patterns) {
    return true;
  }

  return patterns.some((pattern) =>
    pattern.endsWith('/*') ? type.startsWith(pattern.slice(0, -1)) : type === pattern,
  );
}

export function cleanType(value) {
  const type = String(value || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type) ? type : 'application/octet-stream';
}

export function cleanName(value) {
  const name = String(value || '')
    .replace(/[\\/\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, MAX_NAME);

  return name && name !== '.' && name !== '..' ? name : 'file';
}

/** Headers that let a file show (images, PDF, media, text) or force a download. */
export function serveHeaders(file) {
  const inline = INLINE_TYPES.has(file.type);
  const typed = inline || TYPED_DOWNLOADS.has(file.type);
  const type = typed ? (file.type.startsWith('text/') ? `${file.type}; charset=utf-8` : file.type) : 'application/octet-stream';
  const encoded = encodeURIComponent(file.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  const ascii = file.name.replace(/[^\x20-\x7e]|["\\]/g, '_');

  return {
    'Content-Type': type,
    'Content-Length': String(file.size),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    'X-Content-Type-Options': 'nosniff',
    // Opened directly, a file is never a page of this origin: no script, no plugins, no framing it elsewhere.
    'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Cache-Control': file.public ? 'public, max-age=3600' : 'private, max-age=300',
  };
}

/* ---------- signed links for private files ---------- */

export function linkKey(masterKey) {
  return masterKey
    ? Buffer.from(crypto.hkdfSync('sha256', Buffer.from(masterKey), Buffer.alloc(0), 'devr-file-links', 32))
    : crypto.randomBytes(32);
}

/** Links end on an hour boundary at least an hour away, so a page's images stay cacheable. */
export function linkExpiry(nowSeconds = Math.floor(Date.now() / 1000)) {
  return (Math.floor(nowSeconds / LINK_SECONDS) + 2) * LINK_SECONDS;
}

export function signLink(key, file, exp) {
  return crypto.createHmac('sha256', key).update(`${file.app_id}:${file.env}:${file.id}:${exp}`).digest('base64url');
}

export function verifyLink(key, file, exp, sig, nowSeconds = Math.floor(Date.now() / 1000)) {
  const expires = Number(exp);

  if (!Number.isInteger(expires) || expires < nowSeconds || typeof sig !== 'string' || sig.length > 64) {
    return false;
  }

  const expected = Buffer.from(signLink(key, file, expires));
  const given = Buffer.from(sig);

  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/* ---------- handler ---------- */

const ID = /^[0-9a-f-]{36}$/i;

async function readRaw(req, maxBytes) {
  const declared = Number(req.headers['content-length']);

  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(413, `Files can be up to ${Math.round(maxBytes / 1048576)} MB.`, 'too_large');
  }

  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > maxBytes) {
      throw new HttpError(413, `Files can be up to ${Math.round(maxBytes / 1048576)} MB.`, 'too_large');
    }

    chunks.push(chunk);
  }

  if (size === 0) {
    throw new HttpError(400, 'The file is empty.', 'empty');
  }

  return Buffer.concat(chunks);
}

/**
 * @param sql postgres client
 * @param deps.key signing key for private links (linkKey)
 * @param deps.quotaBytes storage per app, Dev and Prod together
 */
export function createFiles(sql, { key, quotaBytes = DEFAULT_QUOTA_MB * 1024 * 1024 }) {
  function origin(req) {
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    return `${proto === 'https' ? 'https' : 'http'}://${req.headers.host}`;
  }

  function describe(req, ctx, file) {
    const path = `${ctx.mount}_api/files/${file.id}/${encodeURIComponent(file.name)}`;
    let url = `${origin(req)}${path}`;

    if (!file.public) {
      const exp = linkExpiry();
      url += `?exp=${exp}&sig=${signLink(key, file, exp)}`;
    }

    return {
      id: file.id,
      name: file.name,
      type: file.type,
      size: Number(file.size),
      public: file.public,
      ownerId: file.owner_id,
      createdAt: file.created_at,
      url,
    };
  }

  const deny = (user) => {
    throw user
      ? new HttpError(403, 'You do not have permission to do that.', 'forbidden')
      : new HttpError(401, 'Sign in to continue.', 'unauthenticated');
  };

  function allowed(rule, user, file) {
    const level = access(rule, user);
    return level === 'all' || (level === 'own' && Boolean(user) && file.owner_id === user.id);
  }

  async function find(ctx, id) {
    if (!ID.test(id ?? '')) {
      return null;
    }

    const [file] = await sql`
      select id, app_id, env, owner_id, name, type, size, public, created_at from app_files
      where id = ${id} and app_id = ${ctx.appId} and env = ${ctx.env}`;

    return file ?? null;
  }

  /** parts: path segments after "files". */
  return async function handleFiles(req, res, ctx, config, parts, auth, searchParams, json) {
    const settings = fileSettings(config);

    if (!settings) {
      throw new HttpError(404, 'File storage is off. Add a "files" section to studio.backend.json.', 'files_off');
    }

    const user = auth.user;
    const [id, extra] = parts;

    if (!id && req.method === 'GET') {
      const level = access(settings.read, user);

      if (level === 'none') {
        deny(user);
      }

      const limit = Math.min(100, Math.max(1, Number(searchParams.get('limit')) || 50));
      const offset = Math.max(0, Number(searchParams.get('offset')) || 0);
      const own = level === 'own' ? sql`and owner_id = ${user.id}` : sql``;
      const rows = await sql`
        select id, app_id, env, owner_id, name, type, size, public, created_at, count(*) over() as total
        from app_files where app_id = ${ctx.appId} and env = ${ctx.env} ${own}
        order by created_at desc limit ${limit} offset ${offset}`;

      return json(res, 200, { items: rows.map((row) => describe(req, ctx, row)), total: Number(rows[0]?.total ?? 0) });
    }

    if (!id && req.method === 'POST') {
      if (!canCreate(settings.upload, user)) {
        deny(user);
      }

      const type = cleanType(req.headers['content-type']);

      if (!typeAllowed(type, settings.types)) {
        throw new HttpError(415, `This app accepts ${settings.types.join(', ')} files.`, 'type_not_allowed');
      }

      const wantsPublic = searchParams.get('public') === '1' || searchParams.get('public') === 'true';

      if (wantsPublic && !settings.allowPublic) {
        throw new HttpError(403, 'This app does not allow public files.', 'public_off');
      }

      const data = await readRaw(req, settings.maxBytes);
      const [{ used }] = await sql`select coalesce(sum(size), 0)::bigint as used from app_files where app_id = ${ctx.appId}`;

      if (Number(used) + data.length > quotaBytes) {
        throw new HttpError(507, 'This app has used all its file storage. Delete some files first.', 'quota');
      }

      const [file] = await sql`
        insert into app_files (app_id, env, owner_id, name, type, size, public, data)
        values (${ctx.appId}, ${ctx.env}, ${user?.id ?? null}, ${cleanName(searchParams.get('name'))}, ${type},
          ${data.length}, ${wantsPublic}, ${data})
        returning id, app_id, env, owner_id, name, type, size, public, created_at`;

      return json(res, 201, describe(req, ctx, file));
    }

    const file = await find(ctx, id);

    if (req.method === 'GET') {
      const viaLink = file && !file.public && verifyLink(key, file, searchParams.get('exp'), searchParams.get('sig'));
      const canRead = file && (file.public || viaLink || allowed(settings.read, user, file));

      if (!canRead) {
        // Same answer for "missing" and "not yours", so ids cannot be probed.
        throw new HttpError(404, 'File not found.', 'not_found');
      }

      // files/<id>: details with a fresh link; files/<id>/<name>: the file itself.
      if (!extra) {
        return json(res, 200, describe(req, ctx, file));
      }

      const [{ data }] = await sql`select data from app_files where id = ${file.id}`;
      res.writeHead(200, serveHeaders(file));

      return res.end(data);
    }

    if (req.method === 'DELETE' && !extra) {
      if (!file || !allowed(settings.delete, user, file)) {
        if (!file || access(settings.delete, user) !== 'none') {
          throw new HttpError(404, 'File not found.', 'not_found');
        }

        deny(user);
      }

      await sql`delete from app_files where id = ${file.id}`;

      return json(res, 204);
    }

    throw new HttpError(405, 'Method not allowed.');
  };
}
