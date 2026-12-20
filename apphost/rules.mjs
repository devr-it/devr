/*
 * Pure access rules and validation for the built-in app backend
 * (unit tested in rules.test.mjs).
 */

/**
 * What a user may do for one operation on a collection.
 * Returns 'all' (every record), 'own' (only records they created) or 'none'.
 */
export function access(rule, user) {
  const entries = Array.isArray(rule) ? rule : [];

  if (entries.includes('public')) {
    return 'all';
  }

  if (user) {
    if (entries.includes('users') || entries.includes(user.role)) {
      return 'all';
    }

    if (entries.includes('owner')) {
      return 'own';
    }
  }

  return 'none';
}

/** Create has no existing owner: "owner" means any signed-in user may create. */
export function canCreate(rule, user) {
  const level = access(rule, user);
  return level === 'all' || level === 'own';
}

/**
 * App role for someone signing in with Devr the first time.
 * devr.roles maps their Devr role (admin, member); then devr.role,
 * the sign-up role, and finally the last (least privileged) role.
 */
export function devrRole(config, teamRole, isFirstUser) {
  const section = config.devr ?? {};
  const has = (role) => typeof role === 'string' && config.roles.includes(role);
  const candidates = [
    isFirstUser ? config.signup?.firstUserRole : null,
    section.roles?.[teamRole],
    section.role,
    config.signup?.role,
  ];

  return candidates.find(has) ?? config.roles[config.roles.length - 1];
}

export function isAdmin(config, user) {
  if (!user) {
    return false;
  }

  const admins = config.admins?.length ? config.admins : [config.roles[0]];

  return admins.includes(user.role);
}

const RESERVED = new Set(['id', 'ownerId', 'createdAt', 'updatedAt']);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class ValidationError extends Error {}

/** An error the API answers with as-is: status, message and a machine-readable code. */
export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Validates record values against the collection's fields (if declared).
 * partial: for updates, required fields may be missing.
 */
export function validateRecord(spec, values, { partial = false } = {}) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new ValidationError('Send the record as a JSON object.');
  }

  const clean = {};

  for (const [key, value] of Object.entries(values)) {
    if (!RESERVED.has(key)) {
      clean[key] = value;
    }
  }

  const fields = spec.fields;

  if (!fields) {
    return clean;
  }

  for (const key of Object.keys(clean)) {
    if (!(key in fields)) {
      throw new ValidationError(`Unknown field "${key}".`);
    }
  }

  for (const [key, declared] of Object.entries(fields)) {
    const required = declared.endsWith('!');
    const type = declared.replace(/!$/, '');
    const value = clean[key];

    if (value === undefined || value === null || value === '') {
      if (required && !partial) {
        throw new ValidationError(`"${key}" is required.`);
      }

      if (required && partial && key in clean) {
        throw new ValidationError(`"${key}" cannot be empty.`);
      }

      continue;
    }

    const fail = (what) => {
      throw new ValidationError(`"${key}" must be ${what}.`);
    };

    switch (type) {
      case 'string':
        if (typeof value !== 'string' || value.length > 1000) {
          fail('text up to 1000 characters');
        }

        break;
      case 'text':
        if (typeof value !== 'string' || value.length > 50_000) {
          fail('text up to 50,000 characters');
        }

        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          fail('a number');
        }

        break;
      case 'boolean':
        if (typeof value !== 'boolean') {
          fail('true or false');
        }

        break;
      case 'date':
        if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
          fail('a date (ISO string like 2026-01-31 or 2026-01-31T09:00:00Z)');
        }

        break;
      case 'email':
        if (typeof value !== 'string' || !EMAIL.test(value) || value.length > 254) {
          fail('an email address');
        }

        break;
      default:
        break;
    }
  }

  return clean;
}

export function parseListQuery(searchParams, spec) {
  const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 50, 1), 200);
  const offset = Math.min(Math.max(Number(searchParams.get('offset')) || 0, 0), 100_000);
  let where = null;

  const whereText = searchParams.get('where');

  if (whereText) {
    try {
      where = JSON.parse(whereText);
    } catch {
      throw new ValidationError('where must be JSON, e.g. {"status":"open"}');
    }

    if (!where || typeof where !== 'object' || Array.isArray(where)) {
      throw new ValidationError('where must be an object of field: value pairs.');
    }
  }

  let sort = { field: 'createdAt', desc: true, numeric: false };
  const sortText = searchParams.get('sort');

  if (sortText) {
    const desc = sortText.startsWith('-');
    const field = sortText.replace(/^-/, '');

    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(field)) {
      throw new ValidationError('sort must be a field name, optionally prefixed with - for descending.');
    }

    const type = spec.fields?.[field]?.replace(/!$/, '');
    sort = { field, desc, numeric: type === 'number' };
  }

  return { limit, offset, where, sort };
}

export function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.created_at,
  };
}

export function publicRecord(row) {
  return {
    ...row.data,
    id: row.id,
    ownerId: row.owner_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
