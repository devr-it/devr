import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptInvite,
  checkJoinPassword,
  inviteRole,
  invitePage,
  PLACEHOLDER_PASSWORD,
  sameOrigin,
  sha256,
  validToken,
} from './invites.mjs';

const TOKEN = 'a'.repeat(43);

/** In-memory stand-in for sqlInviteStore: one app, one environment. */
function memoryStore({ invites = [], users = [] } = {}) {
  const state = { invites, users, sessions: [], audit: [] };
  let nextId = 1;

  return {
    state,
    async claimInvite(tokenHash) {
      const invite = state.invites.find(
        (row) => row.tokenHash === tokenHash && !row.acceptedAt && !row.revokedAt && row.expiresAt > Date.now(),
      );

      if (!invite) {
        return null;
      }

      invite.acceptedAt = Date.now();

      return { id: invite.id, email: invite.email, role: invite.role, appName: 'Orders' };
    },
    async findUser(email) {
      return state.users.find((user) => user.email === email) ?? null;
    },
    async activateUser(id, { role, passwordHash }) {
      const user = state.users.find((row) => row.id === id);
      Object.assign(user, { role, passwordHash, disabled: false });
      return user;
    },
    async createUser(values) {
      const user = { id: `u${nextId++}`, disabled: false, ...values };
      state.users.push(user);
      return user;
    },
    async endSessions(userId) {
      state.sessions = state.sessions.filter((session) => session.userId !== userId);
    },
    async linkInvite(inviteId, userId) {
      state.invites.find((row) => row.id === inviteId).userId = userId;
    },
    async audit(entry) {
      state.audit.push(entry);
    },
  };
}

const invite = (overrides = {}) => ({
  id: 'i1',
  tokenHash: sha256(TOKEN),
  email: 'sara@example.com',
  role: 'staff',
  expiresAt: Date.now() + 7 * 86400_000,
  ...overrides,
});

const hashPassword = async (password) => `hashed:${password}`;
const roles = ['admin', 'staff', 'viewer'];

test('tokens and passwords are checked before anything is used up', () => {
  assert.equal(validToken(TOKEN), TOKEN);
  assert.equal(validToken('short'), null);
  assert.equal(validToken(`${TOKEN}'<`), null);
  assert.equal(validToken(undefined), null);
  assert.deepEqual(checkJoinPassword(''), { password: null });
  assert.ok(checkJoinPassword('short').error);
  assert.ok(checkJoinPassword('x'.repeat(300)).error);
  assert.deepEqual(checkJoinPassword('long enough'), { password: 'long enough' });
});

test('an invite creates the user with the invited role, once', async () => {
  const store = memoryStore({ invites: [invite()] });

  const first = await acceptInvite(store, { token: TOKEN, password: '', roles, hashPassword });
  assert.equal(first.user.email, 'sara@example.com');
  assert.equal(first.user.role, 'staff');
  assert.equal(first.user.passwordHash, PLACEHOLDER_PASSWORD);
  assert.equal(store.state.invites[0].userId, first.user.id);
  assert.equal(store.state.audit.length, 1);

  const second = await acceptInvite(store, { token: TOKEN, password: '', roles, hashPassword });
  assert.equal(second.code, 'expired');
  assert.equal(store.state.users.length, 1);
});

test('expired and cancelled invites do not work', async () => {
  const expired = memoryStore({ invites: [invite({ expiresAt: Date.now() - 1000 })] });
  assert.equal((await acceptInvite(expired, { token: TOKEN, roles, hashPassword })).code, 'expired');

  const revoked = memoryStore({ invites: [invite({ revokedAt: Date.now() })] });
  assert.equal((await acceptInvite(revoked, { token: TOKEN, roles, hashPassword })).code, 'expired');
  assert.equal(revoked.state.users.length, 0);
});

test('a bad password does not use up the invite', async () => {
  const store = memoryStore({ invites: [invite()] });

  assert.equal((await acceptInvite(store, { token: TOKEN, password: 'short', roles, hashPassword })).code, 'password');
  assert.equal(store.state.invites[0].acceptedAt, undefined);

  const ok = await acceptInvite(store, { token: TOKEN, password: 'a good password', roles, hashPassword });
  assert.equal(ok.user.passwordHash, 'hashed:a good password');
});

test('an existing (disabled) user is re-activated, given the role, and other sessions end', async () => {
  const store = memoryStore({
    invites: [invite({ role: 'admin' })],
    users: [{ id: 'old', email: 'sara@example.com', role: 'viewer', disabled: true, passwordHash: 'pbkdf2$x' }],
  });
  store.state.sessions.push({ userId: 'old' }, { userId: 'someone-else' });

  const result = await acceptInvite(store, { token: TOKEN, password: '', roles, hashPassword });
  assert.equal(result.user.id, 'old');
  assert.equal(result.user.role, 'admin');
  assert.equal(result.user.disabled, false);
  assert.equal(result.user.passwordHash, PLACEHOLDER_PASSWORD);
  assert.deepEqual(store.state.sessions, [{ userId: 'someone-else' }]);
});

test('a role the app no longer has falls back to the least privileged one', () => {
  assert.equal(inviteRole('staff', roles), 'staff');
  assert.equal(inviteRole('gone', roles), 'viewer');
});

test('the join form only accepts posts from this host', () => {
  const req = (headers) => ({ headers });
  assert.equal(sameOrigin(req({ host: 'apps.example' })), true);
  assert.equal(sameOrigin(req({ host: 'apps.example', origin: 'https://apps.example' })), true);
  assert.equal(sameOrigin(req({ host: 'internal:8080', 'x-forwarded-host': 'apps.example', origin: 'https://apps.example' })), true);
  assert.equal(sameOrigin(req({ host: 'apps.example', origin: 'https://evil.example' })), false);
  assert.equal(sameOrigin(req({ host: 'apps.example', origin: 'null' })), false);
});

test('the invite page escapes what it shows', () => {
  const page = invitePage({ kind: 'join', appName: '<b>Orders</b>', email: 'a@b.co', role: 'staff', token: TOKEN });
  assert.ok(page.includes('&#60;b&#62;Orders'));
  assert.ok(!page.includes('<b>Orders'));
  assert.ok(page.includes(`value="${TOKEN}"`));
  assert.ok(page.includes('prefers-color-scheme:dark'));

  const gone = invitePage({ kind: 'invalid' });
  assert.ok(gone.includes('already used'));
  assert.ok(!gone.includes('<form'));
});
