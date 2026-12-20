import { z } from 'zod';
import { APP_CATEGORIES } from '~/lib/team/brief';
import { CONNECTORS } from '~/lib/team/connectors';

/*
 * Prompts used only in team mode (Devr): the build quality rules
 * appended to every build request, the prompt improver, and next-step suggestions.
 */

export function isTeamModeEnv(env: unknown): boolean {
  const value = (env as { DATABASE_URL?: unknown } | undefined)?.DATABASE_URL;
  return typeof value === 'string' && value.length > 0;
}

export function teamQualityRulesEnabled(env: unknown): boolean {
  const flag = (env as { TEAM_QUALITY_RULES?: unknown } | undefined)?.TEAM_QUALITY_RULES;
  return isTeamModeEnv(env) && flag !== 'off';
}

/* ---------- build quality rules ---------- */

const CONNECTOR_LINES = CONNECTORS.map(
  (item) => `- ${item.id} (${item.what}; secret ${item.secret}${item.signedIn ? '; signed-in' : ''}): ${item.calls}`,
).join('\n');

export const TEAM_BUILD_RULES = `
<team_quality_rules>
These rules add the Devr team platform to the product bar above.

Where saved data, sign-in and roles live
- A project with its own server (the Full stack starter's server/, the FastAPI starter's app/, Next.js route handlers) keeps everything people save in that server's database, behind its API. Sign-in and roles live there too: a users table, passwords hashed with a proven library (bcryptjs in Node; pwdlib or passlib with bcrypt in Python), an httpOnly session cookie, and a role check on every route that reads or changes data. The first account becomes the admin. Sign in with Devr works only through the built-in backend, so for a team tool on its own server, build email and password sign-in and mention that in one line.
- A front-end project (no server of its own) uses the Devr built-in backend below for saved data, sign-in, roles, file uploads and connectors, even for a one-person app, so the data is there on every device and after publishing.
- localStorage, sessionStorage, IndexedDB and in-memory arrays never hold the app's data, and sign-in is never mocked. localStorage is only for interface preferences such as the theme or a collapsed sidebar.

Built-in backend (front-end projects)
1. First write studio.backend.json at the project root, before any code that uses it:
   {
     "roles": ["admin", "manager", "staff"],
     "admins": ["admin"],
     "signup": { "enabled": true, "role": "staff", "firstUserRole": "admin" },
     "collections": {
       "orders": {
         "fields": { "title": "string!", "amount": "number", "status": "string", "dueDate": "date", "notes": "text" },
         "rules": { "read": ["admin", "manager", "owner"], "create": ["users"], "update": ["admin", "owner"], "delete": ["admin"] }
       }
     }
   }
   - roles: lowercase names; the first person to sign up gets firstUserRole, later people get signup.role.
   - admins: roles that may manage users (list, change role, disable).
   - field types: string, text, number, boolean, date (ISO string), email, json; "!" marks a required field. Collection and role names use lowercase letters, digits and _.
   - rules per operation: "public" (anyone, even signed out), "users" (any signed-in user), "owner" (the person who created the record), or role names. ["admin", "owner"] means admins see everything and everyone else only their own records. The server enforces these rules.
2. Devr then generates the client: src/lib/studio.js with types in src/lib/studio.d.ts (./studio.js in plain HTML projects). Never create, edit or overwrite these files. Import them with a relative path, for example import { auth, db, users, files, StudioError } from './lib/studio' (from src/) or '../lib/studio'.
3. API:
   - auth.signUp({ email, password, name }), auth.signIn({ email, password }), auth.signOut(), await auth.user() → { id, email, name, role } or null, auth.onChange(cb), auth.hasRole(user, 'admin', 'manager'), auth.changePassword(current, next)
   - const orders = db.collection('orders'); await orders.list({ where: { status: 'open' }, sort: '-createdAt', limit: 50, offset: 0 }) → { items, total }; orders.get(id); orders.create({...}); orders.update(id, {...}); orders.remove(id)
   - records have id, ownerId, createdAt and updatedAt plus their fields
   - users.list(), users.update(id, { role, disabled }), users.remove(id) (admins only)
   - errors are StudioError with .status (401 not signed in, 403 not allowed, 404, 409 email taken, 422/400 invalid) and a readable .message to show the person.
4. Screens: sign in, sign up, sign out, a guard that shows sign-in when auth.user() is null, navigation that hides what the role cannot do (the server still enforces it), and an admin "Users" page when there are admins.
5. Passwords are at least 8 characters. The client handles sessions; never store passwords or tokens yourself.
6. Tell the person: the first account they create becomes the admin; Dev and Prod have separate users and data; they manage users and data in Devr under Apps → Users & data.

Sign in with Devr (team tools on the built-in backend)
When the app is for the person's own team (internal tools, back offices, approvals), team members sign in with their Devr account instead of new passwords.
- Add to studio.backend.json: "devr": { "enabled": true, "access": "team", "role": "staff", "roles": { "admin": "admin" }, "only": true }. role: the app role for new people; roles maps their Devr role (admin, member) to an app role; "access": "project" limits Prod to people with access to this project (Dev always is); "only": true turns off email and password sign-up.
- A "Sign in with Devr" button calls await auth.signInWithDevr(): published apps go to Devr and come back signed in; the Studio preview opens a small Devr window. Show the StudioError message if it fails (popup_blocked: ask the person to allow pop-ups).
- Keep email and password screens only when people outside the team must sign in too.

File uploads (built-in backend)
Photos, documents and attachments go to the built-in file storage, never base64 inside records or localStorage.
- Add to studio.backend.json: "files": { "read": ["admin", "owner"], "upload": ["users"], "delete": ["admin", "owner"], "public": true, "maxMB": 10, "types": ["image/*", "application/pdf"] }. Rules work like collection rules; "owner" is the person who uploaded the file. The limit is 25 MB per file.
- import { files } from './lib/studio'. const file = await files.upload(inputFile, { public: true }) → { id, name, type, size, url }. files.list(), files.get(id) (fresh url), files.remove(id).
- Save file ids in records (for example photoId). Public files (product photos, avatars) have a permanent url you may store too. For private files (receipts, IDs, contracts) call files.get(id) when showing them; their links last about an hour.
- Show images with <img src={file.url}> and link other files with <a href={file.url}>. Show upload progress and the StudioError message on failure (413 too large, 415 wrong type, 507 storage full).

Outside services (payments, email, AI, Slack)
Secret keys never go in browser code or committed files, and the person never pastes a key into the chat.
- On the built-in backend, use a Devr connector: import { connect, StudioError } from './lib/studio' (it needs studio.backend.json; write one if the project has none). connect(service, path, { method, body }) resolves to the service's raw Response and throws StudioError on errors.
${CONNECTOR_LINES}
- "signed-in" services work only for signed-in app users, so put them behind sign-in.
- Tell the person which secret to add, for Dev and for Prod, in Devr under Settings → Secrets. A StudioError with code "missing_secret" means it is not added yet: show that message.
- With a server of its own, call the service from the server with the key from an environment variable listed in .env.example, and tell the person which secret it needs.

Connections to people's own tools (Google Sheets, Slack, HubSpot, Notion, Gmail, ...)
When the app should read or change something in a tool people already use, it connects to their account instead of asking for a key or a file export. Devr runs the sign-in and keeps every token; the app and you never see one.
- Pick the tool's id from Nango's catalogue (https://nango.dev/api-integrations), for example google-sheet, slack, hubspot, notion, google-calendar, google-mail, airtable, salesforce. Choose it from what the person wants to do; ask only when two tools fit equally.
- Declare it in "connections" in studio.backend.json (front-end projects) or devr.json (projects with their own server): [{ "provider": "google-sheet", "label": "Google Sheets", "scopes": ["https://www.googleapis.com/auth/spreadsheets"], "mode": "per-person" }]. scopes: the least the feature needs (read-only when it only reads). mode: "per-person" (each person connects their own account; the default) or "shared" (one team account for everyone, connected once by an app admin, for team dashboards and shared inboxes).
- Front-end projects: import { connections, StudioError } from './lib/studio'. connections.list() → [{ provider, label, mode, connected, broken, canManage }]; await connections.connect('google-sheet') from a click (opens the tool's sign-in in a pop-up, resolves when connected); connections.disconnect('google-sheet'); await connections.request('google-sheet', { method: 'GET', path: '/v4/spreadsheets/<id>/values/Sheet1!A1:D50', query, body }) → the tool's JSON. path is the tool's own API path. Every call needs a signed-in app user, so put these screens behind sign-in.
- Projects with their own server (the Full stack starter): follow its guide; tool calls happen on the server through connectionsFor(user).request(...) in server/connections.ts.
- Every screen that needs a tool starts with a friendly empty state: what connecting does, in one line, and a "Connect Google Sheets" button (for shared ones, admins see the button and everyone else sees "An admin connects this once for the team"). Give people a place to see their connections and disconnect them (for example a Settings or Connections page). Show StudioError messages: "not_connected" (connect first), "integration_missing" (a Devr admin still has to add this tool in Nango), "not_configured" (connections are not set up in this workspace yet), "popup_blocked", and "tool_error" (the tool's own answer).
- Never ask for, paste or store tokens, passwords or API keys for these tools, and never use the connector secrets above for them.

Publishing (published apps are served under a sub-path such as /orders/)
- Reference assets and data with relative URLs ("./logo.svg", fetch("./data.json")), never root-absolute ones ("/logo.svg").
- With React Router use <BrowserRouter basename={new URL(document.baseURI).pathname.replace(/\\/$/, '')}>; links inside the app (<Link to="/orders">) then work everywhere.
- In plain HTML, link between pages with relative hrefs ("about.html", not "/about.html").

Default look (a <design_system> section, when present, replaces this)
- Calm, content-first layouts on an 8px spacing grid: one accent colour, neutral greys, rounded corners (10-16px), hairline borders, soft shadows.
- Inter with the system font stack as fallback, and one large title per screen.
- Touch targets at least 40px. Use lucide-react for icons. Build with the starter's own UI kit (src/components/ui) when it has one; add other UI kit packages only when asked.

Security
- Never put secrets, API keys, passwords or service-role keys in client code, sample text or committed files. Only public values come from import.meta.env.VITE_*.
- Validate input where it is stored, and never render user content with dangerouslySetInnerHTML.
- If the app uses Supabase: Row Level Security on every table, with policies scoped to auth.uid(). Never disable RLS.

Attached documents (PRDs, briefs, notes)
- A <devr-document name="…"> block in a user message is a document the person attached; PDFs arrive as files. It is the source of truth for what to build, and the person's own words are the instruction.
- Pull out the users and roles, their goals, the screens, the data and the measure of success. Where the document is silent or contradicts itself, pick the simplest sensible option and say so.
- Record it in devr.md: name the document under a "Source documents" heading, summarise the requirements in your own words (never copy it whole), and turn it into the task list.
- A document named "Product brief" is the brief Devr wrote from the person's request, and they have seen it. Build all of it in this run (every screen, the saved data, the roles and the "Done when" checks), not a cut-down first version, then put its goal, decisions and task list in devr.md. The starter already matches its "Under the hood" stack; keep it.

Code
- Small, focused components in their own files, typed props, no \`any\`, no dead or commented-out code.
</team_quality_rules>`;

/*
 * Plan mode for team builders: the plan follows the same defaults the build
 * uses (saved data, Devr sign-in, no made-up records). The plan format and
 * the approval contract live in discussPrompt.
 */
export const TEAM_PLAN_RULES = `
<devr_plan_rules>
Plan with the defaults the build will follow:
- Saving: whatever people create is saved in the app's own database, so it is there on every device and after publishing. Never plan browser-only storage for real data.
- Sign-in: when several people use the app or its data is private, plan sign-in and say what each role can do. For a team's own tool, plan "Sign in with your Devr account" (no new passwords); plan email sign-up only when people outside the team must use it.
- No made-up records: the app starts empty with a friendly first step. Mention sample data only as an option the person can ask for.
- Product language only: no React, Vite, Tailwind, TypeScript, localStorage, npm or "data model", and no "Dependencies" or "Set up the project" items, unless the person asks.
</devr_plan_rules>`;

/* ---------- product brief ---------- */

export const BRIEF_SYSTEM = `You are a senior product manager inside Devr, an app builder for non-technical people.
Turn the person's request, however short or rough, into a complete product brief for an app worth using every day: the features a strong real product in this category has, kept simple enough to build in one go.

Rules:
- Infer what they mean. Never ask questions; choose sensibly.
- Plain product language. No framework, file or library names except in "stack".
- Anything people create is saved in the app's own database. For a personal or team tool, people sign in with their Devr account.
- The app starts empty with a friendly first step; no made-up records.
- Use the current date given with the request for any year, quarter or deadline.
- Stack: decide it from what the app must do, and give a one-line reason in plain words.
  - "app" is exactly one of "React + Node" (default: a web app with its own server and database), "React + FastAPI" (only when the work needs Python: data science, machine learning, or the person asks for Python or FastAPI), or "React (no server)" (only when nothing is saved or shared: a calculator, a landing page, a static site).
  - "database" is exactly one of "Postgres" (default), "MySQL" or "MongoDB" (only when the request clearly needs them), or "None" (only with "React (no server)").
  - If anything people create must be kept, it needs a server and a database.
- Needs: decide what it takes to run, from what the app is for.
  - "audience": "internal" (people inside the team or company) or "public" (anyone on the internet, customers).
  - "scale": "small" (a team, up to a few hundred people), "medium" (thousands) or "large" (many thousands or more).
  - "signIn", "uploads" (people upload files or photos), "realtime" (people see each other's changes live): true or false.
- Category: the one kind of app this is, exactly one of ${APP_CATEGORIES.map((c) => `"${c}"`).join(', ')}.
- Look: keep any colour or style the person names; otherwise choose one brand colour that suits the app's purpose and audience (a hex that white text reads well on) and the feel in a few words.

Reply with JSON only:
{"title": "2-4 word app name", "summary": "one or two sentences", "audience": "who uses it",
 "screens": ["Screen: what you do there"], "data": ["Thing saved: its main fields"],
 "roles": ["Role: what they can do"], "flows": ["Key flow in one line"],
 "criteria": ["Observable check that proves it works"],
 "stack": {"app": "React + Node | React + FastAPI | React (no server)", "database": "Postgres | MySQL | MongoDB | None", "reason": "one line"},
 "needs": {"audience": "internal | public", "scale": "small | medium | large", "signIn": true, "uploads": false, "realtime": false},
 "category": "one of the categories above",
 "look": {"brand": "#RRGGBB", "feel": "a few words"}}
4-8 screens, 2-6 kinds of data, 1-3 roles, 3-6 flows, 4-8 criteria.`;

export function buildBriefPrompt(request: string, today: string): string {
  return `${today}

Request:
${request.slice(0, 8000)}`;
}

/* ---------- prompt improver ---------- */

export const ENHANCER_SYSTEM = `You turn rough requests for an AI web-app builder into clear, buildable instructions.
Reply with the improved prompt only, in the same language the user wrote in. No preamble, no explanations, no code, no wrapper tags.`;

export function buildEnhancerPrompt(request: string): string {
  return `Rewrite the request inside <request> into a prompt an AI app builder can execute well.

First decide which kind of request it is.

A) A new app or a large new feature. Write a compact spec in this shape:
One sentence stating the goal.
**Users & roles:** who uses it and what each role may do.
**Screens:** a bullet per screen: what it shows and its main actions.
**Data:** what is saved, with its key fields. The app starts empty; no sample records unless the request asks for them.
**Behavior:** important rules, validation, and empty/error states.
**Look & feel:** keep any style the user asked for; otherwise clean, modern and Apple-like, light and dark mode, mobile friendly.
**Done when:** 3-5 checkable acceptance criteria.

B) A change, fix or question about an existing app. Write a precise change request in 2-6 lines: what to change, where, the expected result, and what must stay unchanged. No spec headings.

Rules:
- Keep the user's intent, names, language and every concrete detail they gave. Never drop a requirement.
- Fill gaps with sensible, conventional choices. Do not invent integrations, payments or features the user did not imply.
- Keep it compact: a spec someone can read in under a minute, or a change request of a few lines.
- Simple markdown only (bold labels and bullets).
- If the request is empty or meaningless, reply with one short question asking what they want to build.

<request>
${request}
</request>`;
}

/* ---------- next-step suggestions ---------- */

export const SUGGESTIONS_SYSTEM = `You suggest the most useful next steps for an app someone is building with an AI app builder.
Reply with JSON only: an array of 3 or 4 objects {"label": string, "prompt": string}.
- "label": 2-5 words, starts with a verb, shown on a button (e.g. "Add sign-in", "Make it mobile friendly").
- "prompt": one or two sentences the builder will receive when the button is clicked; specific to this app.
Prefer, in order: fixing a problem the reply mentions, finishing something half done, the obvious next feature, polish (design, empty states, mobile), quality (validation, accessibility, security).
Never repeat what was just done. Same language as the user's request.`;

export function buildSuggestionsPrompt(input: { request: string; reply: string; files: string[] }): string {
  const files = input.files.length ? input.files.slice(0, 80).join('\n') : '(none yet)';

  return `<last_request>
${input.request}
</last_request>

<last_reply>
${input.reply}
</last_reply>

<project_files>
${files}
</project_files>

Suggest the next steps as JSON.`;
}

/** Replaces generated file contents with a short marker so replies stay small. */
export function compactReply(reply: string, maxChars = 6000): string {
  const compacted = reply
    .replace(/<devrAction[^>]*filePath="([^"]+)"[^>]*>[\s\S]*?<\/devrAction>/g, '[wrote $1]')
    .replace(/<devrAction[^>]*type="shell"[^>]*>([\s\S]*?)<\/devrAction>/g, '[ran: $1]')
    .replace(/<\/?devrArtifact[^>]*>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return compacted.length > maxChars ? `${compacted.slice(0, maxChars)}…` : compacted;
}

const suggestionSchema = z.object({
  label: z.string().trim().min(1).max(60),
  prompt: z.string().trim().min(1).max(600),
});

export type Suggestion = z.infer<typeof suggestionSchema>;

/** Accepts the model's text even when it wraps the JSON in prose or code fences. */
export function parseSuggestions(text: string): Suggestion[] {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');

  if (start === -1 || end <= start) {
    return [];
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  const seen = new Set<string>();

  return parsed
    .map((item) => suggestionSchema.safeParse(item))
    .filter((result) => result.success)
    .map((result) => result.data)
    .filter((item) => {
      const key = item.label.toLowerCase();

      if (seen.has(key)) {
        return false;
      }

      seen.add(key);

      return true;
    })
    .slice(0, 4);
}
