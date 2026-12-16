import type { DesignTokens } from '~/lib/team/library';

/*
 * Built-in library items, inserted once (by seed_key). Teams can duplicate and
 * change them; built-ins themselves are editable only by admins.
 */

export interface LibrarySeed {
  seedKey: string;
  kind: 'design' | 'skill';
  name: string;
  description: string;
  icon: string;
  tags: string[];
  tokens?: DesignTokens;
  instructions: string;
  isDefault?: boolean;

  /** Earlier built-in instructions. A row still holding one of them exactly (nobody edited it) is upgraded. */
  replaces?: string[];
}

const status = { success: '#34C759', warning: '#FF9F0A', danger: '#FF3B30' };

export const LIBRARY_SEEDS: LibrarySeed[] = [
  /* ---------- design systems ---------- */
  {
    seedKey: 'design.calm-product',
    kind: 'design',
    name: 'Calm Product',
    description: 'Calm, Apple-like product UI: light surfaces, one confident blue, generous whitespace.',
    icon: 'i-ph:apple-logo',
    tags: ['apple', 'clean', 'default'],
    isDefault: true,
    tokens: {
      mode: 'both',
      colors: {
        primary: '#0B5FD6',
        primaryText: '#FFFFFF',
        accent: '#5E5CE6',
        background: '#F5F5F7',
        surface: '#FFFFFF',
        text: '#1C1C1E',
        muted: '#6E6E73',
        border: '#E5E5EA',
        ...status,
      },
      fonts: { heading: 'System (SF Pro / Segoe)', body: 'System (SF Pro / Segoe)' },
      radius: 12,
      density: 'comfortable',
      shadow: 'soft',
    },
    instructions: `- Large, tight headlines (-0.02em tracking), quiet secondary text, one primary action per screen.
- Content in white cards on the light gray background; hairline borders; translucent sticky headers with backdrop blur.
- Segmented controls instead of tabs where there are 2-4 options; switches for booleans.
- Subtle motion: 150-250ms ease-out for hover, press (scale 0.98) and sheet transitions; respect reduced motion.
- Icons: thin line icons (Lucide or Phosphor), 18-20px, never decorative clutter.`,
  },
  {
    seedKey: 'design.devr-clay',
    kind: 'design',
    name: 'Devr Clay',
    description: 'Warm and solid: fired-clay accent on ink and paper, bold lowercase headlines, brick-like cards.',
    icon: 'i-ph:sparkle',
    tags: ['warm', 'bold', 'brand'],
    tokens: {
      mode: 'both',
      colors: {
        primary: '#C8471F',
        primaryText: '#FFFFFF',
        accent: '#16171D',
        background: '#F7F4F1',
        surface: '#FFFFFF',
        text: '#16171D',
        muted: '#6B6660',
        border: '#E8E1DA',
        ...status,
      },
      fonts: { heading: 'Plus Jakarta Sans', body: 'Inter' },
      radius: 10,
      density: 'comfortable',
      shadow: 'soft',
    },
    instructions: `- Warm paper background (#F7F4F1), white cards with a 1px warm border; ink (#16171D) for text and secondary buttons.
- Clay (#C8471F) only for the main action, links and key numbers; never large clay backgrounds.
- Headlines bold with tight tracking (-0.03em); short, confident copy.
- Lay out content in a strict grid like brickwork: equal gutters, aligned edges, cards of consistent heights per row.
- Motion: things settle into place (short 180ms ease-out translate + fade), like a brick being set.`,
  },
  {
    seedKey: 'design.midnight-fintech',
    kind: 'design',
    name: 'Midnight Fintech',
    description: 'Dark, premium finance look with emerald accents and crisp numbers.',
    icon: 'i-ph:chart-line-up',
    tags: ['dark', 'finance', 'dashboard'],
    tokens: {
      mode: 'dark',
      colors: {
        primary: '#10B981',
        primaryText: '#04130D',
        accent: '#38BDF8',
        background: '#0B0F14',
        surface: '#121821',
        text: '#E6EDF3',
        muted: '#8B98A9',
        border: '#1F2A37',
        success: '#22C55E',
        warning: '#F59E0B',
        danger: '#F43F5E',
      },
      fonts: { heading: 'Manrope', body: 'Inter' },
      radius: 14,
      density: 'comfortable',
      shadow: 'none',
    },
    instructions: `- Numbers are the hero: tabular figures (font-variant-numeric: tabular-nums), large KPI values, green/red deltas with arrows.
- Charts with thin lines, subtle gradient fills under lines, no heavy grid lines.
- Cards separated by 1px borders, not shadows. Small uppercase labels (11-12px, 0.06em tracking).
- Use the accent sparingly for links and selected states.`,
  },
  {
    seedKey: 'design.enterprise-console',
    kind: 'design',
    name: 'Enterprise Console',
    description: 'Dense, efficient admin and operations UI for power users.',
    icon: 'i-ph:squares-four',
    tags: ['admin', 'dense', 'operations'],
    tokens: {
      mode: 'light',
      colors: {
        primary: '#2563EB',
        primaryText: '#FFFFFF',
        accent: '#0EA5E9',
        background: '#F8FAFC',
        surface: '#FFFFFF',
        text: '#0F172A',
        muted: '#64748B',
        border: '#E2E8F0',
        success: '#16A34A',
        warning: '#D97706',
        danger: '#DC2626',
      },
      fonts: { heading: 'IBM Plex Sans', body: 'IBM Plex Sans' },
      radius: 6,
      density: 'compact',
      shadow: 'none',
    },
    instructions: `- Left navigation rail with grouped sections; top bar with global search and user menu.
- Data tables are first-class: sticky headers, sortable columns, row selection, bulk actions bar, pagination, inline status badges.
- Filters as a toolbar above tables (search, dropdown filters, saved views).
- Forms in two columns on wide screens; labels above inputs; helper text below.
- Keyboard friendly: visible focus, shortcuts for common actions where sensible.`,
  },
  {
    seedKey: 'design.soft-pastel',
    kind: 'design',
    name: 'Soft Pastel',
    description: 'Friendly, rounded consumer style with pastel colors and playful details.',
    icon: 'i-ph:flower-lotus',
    tags: ['playful', 'consumer', 'rounded'],
    tokens: {
      mode: 'light',
      colors: {
        primary: '#7C5CFF',
        primaryText: '#FFFFFF',
        accent: '#FF7AB6',
        background: '#FBF8FF',
        surface: '#FFFFFF',
        text: '#2A2340',
        muted: '#7A7391',
        border: '#ECE6F7',
        success: '#2BB673',
        warning: '#FFB020',
        danger: '#F0506E',
      },
      fonts: { heading: 'Nunito', body: 'Nunito' },
      radius: 20,
      density: 'spacious',
      shadow: 'soft',
    },
    instructions: `- Very rounded cards and pill buttons; pastel tinted backgrounds for sections (primary at 8-12% opacity).
- Friendly copy and empty states with simple illustrations or emoji.
- Bouncy but short micro-interactions (spring on press), confetti or checkmark animation on success.`,
  },
  {
    seedKey: 'design.editorial',
    kind: 'design',
    name: 'Editorial',
    description: 'Magazine-like layout with serif headlines, strong typography and black & white.',
    icon: 'i-ph:newspaper',
    tags: ['content', 'serif', 'landing'],
    tokens: {
      mode: 'light',
      colors: {
        primary: '#111111',
        primaryText: '#FFFFFF',
        accent: '#C2410C',
        background: '#FBFAF7',
        surface: '#FFFFFF',
        text: '#111111',
        muted: '#6B6B6B',
        border: '#E7E3DA',
        ...status,
      },
      fonts: { heading: 'Playfair Display', body: 'Source Serif 4' },
      radius: 2,
      density: 'spacious',
      shadow: 'none',
    },
    instructions: `- Typography carries the design: huge serif headlines, generous line-height (1.6-1.7) for body, max 68ch line length.
- Asymmetric grids, large images with captions, pull quotes, thin rules between sections.
- Buttons are understated (text with underline or thin outlined rectangles).`,
  },
  {
    seedKey: 'design.glass-aurora',
    kind: 'design',
    name: 'Glass Aurora',
    description: 'Dark glassmorphism over soft aurora gradients; modern and futuristic.',
    icon: 'i-ph:sparkle',
    tags: ['dark', 'glass', 'gradient'],
    tokens: {
      mode: 'dark',
      colors: {
        primary: '#8B5CF6',
        primaryText: '#FFFFFF',
        accent: '#22D3EE',
        background: '#070712',
        surface: '#14142B',
        text: '#F4F4FF',
        muted: '#A1A1C2',
        border: '#2A2A4A',
        success: '#34D399',
        warning: '#FBBF24',
        danger: '#FB7185',
      },
      fonts: { heading: 'Plus Jakarta Sans', body: 'Inter' },
      radius: 18,
      density: 'comfortable',
      shadow: 'strong',
    },
    instructions: `- Background: blurred radial gradients (primary and accent at 25-35% opacity) behind content.
- Surfaces: semi-transparent (rgba of surface at 60-70%) with backdrop-filter: blur(20px) and a 1px light border (white at 8-12%).
- Gradient text for hero headlines; glowing focus rings in the accent color.`,
  },
  {
    seedKey: 'design.desert-arabic',
    kind: 'design',
    name: 'Desert (Arabic first)',
    description: 'Right-to-left first design with warm sand tones and Arabic typography.',
    icon: 'i-ph:translate',
    tags: ['arabic', 'rtl', 'warm'],
    tokens: {
      mode: 'light',
      colors: {
        primary: '#B4532A',
        primaryText: '#FFFFFF',
        accent: '#0F766E',
        background: '#FAF6F0',
        surface: '#FFFFFF',
        text: '#2B2118',
        muted: '#7C6E60',
        border: '#EADFD2',
        ...status,
      },
      fonts: { heading: 'IBM Plex Sans Arabic', body: 'IBM Plex Sans Arabic' },
      radius: 12,
      density: 'comfortable',
      shadow: 'soft',
    },
    instructions: `- Build RTL first: <html dir="rtl" lang="ar">, logical CSS properties (margin-inline-start, padding-inline, inset-inline), mirrored icons for direction.
- Arabic copy by default with an English toggle if the request mentions both; never mix directions inside one line without <bdi>.
- Line-height 1.7+ for Arabic text; avoid letter-spacing on Arabic; numbers may stay Western digits unless asked.`,
  },
  {
    seedKey: 'design.neo-brutalist',
    kind: 'design',
    name: 'Neo Brutalist',
    description: 'Bold, loud and graphic: thick borders, offset shadows, bright yellow.',
    icon: 'i-ph:cube',
    tags: ['bold', 'startup', 'landing'],
    tokens: {
      mode: 'light',
      colors: {
        primary: '#FFD400',
        primaryText: '#000000',
        accent: '#FF5C8A',
        background: '#FFFBEB',
        surface: '#FFFFFF',
        text: '#000000',
        muted: '#3F3F46',
        border: '#000000',
        success: '#22C55E',
        warning: '#F97316',
        danger: '#EF4444',
      },
      fonts: { heading: 'Space Grotesk', body: 'DM Sans' },
      radius: 0,
      density: 'comfortable',
      shadow: 'strong',
    },
    instructions: `- 2-3px solid black borders on every card, input and button; hard offset shadows (4px 4px 0 #000), no blur.
- Buttons move on press (translate 2px, shadow shrinks). Big uppercase headings, stickers and badges at slight angles.`,
  },
  {
    seedKey: 'design.clean-material',
    kind: 'design',
    name: 'Clean Material',
    description: 'Familiar, structured Android-style UI with clear elevation and teal accents.',
    icon: 'i-ph:android-logo',
    tags: ['mobile', 'structured'],
    tokens: {
      mode: 'both',
      colors: {
        primary: '#00796B',
        primaryText: '#FFFFFF',
        accent: '#FF8F00',
        background: '#F6F8F8',
        surface: '#FFFFFF',
        text: '#1B1F1F',
        muted: '#5F6B6B',
        border: '#DDE3E3',
        success: '#2E7D32',
        warning: '#ED6C02',
        danger: '#D32F2F',
      },
      fonts: { heading: 'Roboto', body: 'Roboto' },
      radius: 16,
      density: 'comfortable',
      shadow: 'soft',
    },
    instructions: `- Top app bar, floating action button for the main create action, bottom navigation on mobile.
- Filled and tonal buttons, outlined text fields with floating labels, chips for filters, snackbars for feedback.`,
  },

  /* ---------- skills ---------- */
  {
    seedKey: 'skill.security',
    kind: 'skill',
    name: 'Security baseline',
    description: 'Secure defaults for auth, data, secrets and input handling.',
    icon: 'i-ph:shield-check',
    tags: ['security'],
    instructions: `- Never put secrets, API keys or service credentials in client code or committed files; read them from environment variables on a server.
- Validate every input on the server (types, lengths, formats) and encode output; never build SQL or HTML by string concatenation.
- Enforce authorization on the server for every read and write, including "users only see their own records". Hiding a button is not security.
- Passwords: hashed by the auth system, minimum 8 characters, generic error messages ("email or password is wrong"), rate-limit sign-in.
- Uploads: check type and size, store outside the web root, generate file names.
- Use HTTPS links, set rel="noopener noreferrer" on external links, avoid dangerouslySetInnerHTML unless the content is sanitized.
- Explain any security trade-off you make in one sentence to the user.`,
  },
  {
    seedKey: 'skill.accessibility',
    kind: 'skill',
    name: 'Accessibility (WCAG AA)',
    description: 'Keyboard, screen reader and contrast requirements built in.',
    icon: 'i-ph:person-simple-circle',
    tags: ['a11y', 'quality'],
    instructions: `- Semantic HTML first: buttons for actions, links for navigation, one h1 per page, landmarks (header, nav, main, footer).
- Every input has a visible label; errors are announced (aria-live) and tied to the field (aria-describedby).
- Full keyboard support: logical tab order, visible focus, Escape closes dialogs, focus is trapped in and returned from modals.
- Text contrast at least 4.5:1 (3:1 for large text and UI parts); never rely on color alone for meaning.
- Images have meaningful alt text (empty alt for decorative ones); respect prefers-reduced-motion.`,
  },
  {
    seedKey: 'skill.arabic-rtl',
    kind: 'skill',
    name: 'Arabic & RTL',
    description: 'Bilingual Arabic/English apps with correct right-to-left layout.',
    icon: 'i-ph:translate',
    tags: ['arabic', 'rtl', 'i18n'],
    instructions: `- Keep all user-facing strings in one translations object (ar, en) and a small t() helper; default language Arabic unless told otherwise.
- Set dir and lang on <html> when switching language; use logical CSS properties so the layout mirrors automatically.
- Use an Arabic-capable font (IBM Plex Sans Arabic, Cairo or Tajawal) with line-height 1.7 for Arabic.
- Format dates, numbers and currency with Intl (ar-SA / en-US); SAR amounts as "1,250.00 ر.س" in Arabic.
- Mirror directional icons (arrows, chevrons), but not logos, media controls or checkmarks.`,
  },
  {
    seedKey: 'skill.dashboards',
    kind: 'skill',
    name: 'Dashboards & charts',
    description: 'KPI cards, charts and tables that read clearly.',
    icon: 'i-ph:chart-bar',
    tags: ['dashboard', 'data'],
    instructions: `- Lead with 3-5 KPI cards (value, label, change vs previous period), then charts, then the detailed table.
- Pick the chart for the question: line for trends over time, bar for comparing categories, stacked bar for composition, never pie for more than 4 slices.
- Use Recharts (React) unless the project already has a chart library; label axes, format numbers (k/M), show tooltips.
- Provide date-range and filter controls at the top; show loading skeletons and an empty state.
- Compute every figure from the app's saved data. Before there is any, show an empty state that says what will appear; never show sample figures.`,
    replaces: [
      `- Lead with 3-5 KPI cards (value, label, change vs previous period), then charts, then the detailed table.
- Pick the chart for the question: line for trends over time, bar for comparing categories, stacked bar for composition, never pie for more than 4 slices.
- Use Recharts (React) unless the project already has a chart library; label axes, format numbers (k/M), show tooltips.
- Provide date-range and filter controls at the top; show loading skeletons and an empty state.
- Realistic sample data generated in a separate module so it is easy to replace with real data.`,
    ],
  },
  {
    seedKey: 'skill.forms',
    kind: 'skill',
    name: 'Forms & validation',
    description: 'Robust forms with clear validation and good UX.',
    icon: 'i-ph:textbox',
    tags: ['forms', 'ux'],
    instructions: `- Use react-hook-form with zod schemas in React projects; one schema shared by the form and any API call.
- Validate on blur and on submit, not on every keystroke; show the error under the field in plain language.
- Disable the submit button while submitting and show progress; on success show confirmation and reset or navigate.
- Correct input types and autocomplete attributes (email, tel, name, one-time-code); numeric keypad for numbers on mobile.
- Long forms are split into steps with a progress indicator and the ability to go back without losing data.`,
  },
  {
    seedKey: 'skill.testing',
    kind: 'skill',
    name: 'Testing',
    description: 'Add focused automated tests for logic and key flows.',
    icon: 'i-ph:check-square-offset',
    tags: ['quality', 'tests'],
    instructions: `- Use Vitest (and @testing-library/react for components) in Vite projects; add a "test" script.
- Test business logic (calculations, validation, permissions) with unit tests and the main user flow with one component test.
- Keep logic out of components so it can be tested without rendering.
- Run the tests after changes and report the result honestly; fix failures before finishing.`,
  },
  {
    seedKey: 'skill.performance',
    kind: 'skill',
    name: 'Performance',
    description: 'Fast loading and smooth interaction by default.',
    icon: 'i-ph:lightning',
    tags: ['performance'],
    instructions: `- Lazy-load routes and heavy components (charts, editors, maps) with React.lazy / dynamic import.
- Images: correct sizes, modern formats, loading="lazy" below the fold, explicit width/height to avoid layout shift.
- Virtualize lists longer than ~200 rows; debounce search inputs (250ms).
- Avoid unnecessary re-renders (stable callbacks, memoized derived data) only where it matters; do not micro-optimize everything.`,
  },
  {
    seedKey: 'skill.landing-seo',
    kind: 'skill',
    name: 'Landing page & SEO',
    description: 'High-converting marketing pages with solid SEO basics.',
    icon: 'i-ph:megaphone',
    tags: ['marketing', 'seo'],
    instructions: `- Structure: hero (clear value proposition + one primary CTA), social proof, features/benefits, how it works, testimonials, FAQ, final CTA, footer.
- Write specific, benefit-led copy; no lorem ipsum.
- SEO: unique <title> and meta description, Open Graph and Twitter tags, one h1, descriptive headings, alt text, a favicon.
- Fast first paint: no blocking scripts in head, optimized hero image, system or preloaded fonts.`,
  },
  {
    seedKey: 'skill.mobile-pwa',
    kind: 'skill',
    name: 'Mobile first & PWA',
    description: 'Phone-first layouts that can be installed like an app.',
    icon: 'i-ph:device-mobile',
    tags: ['mobile', 'pwa'],
    instructions: `- Design for 375px width first, then enhance for tablet and desktop.
- Touch targets at least 44x44px, bottom navigation for 3-5 main sections, sticky primary actions within thumb reach.
- Respect safe areas (env(safe-area-inset-*)), avoid hover-only interactions.
- Add a web manifest (name, icons, theme color, display standalone) so the app can be installed to the home screen.`,
  },
  {
    seedKey: 'skill.data-model',
    kind: 'skill',
    name: 'Database & data model',
    description: 'Clean relational schemas, migrations and reference data.',
    icon: 'i-ph:database',
    tags: ['database', 'data', 'schema'],
    instructions: `- Start from the entities and their relations; write them down before code (table, key fields, foreign keys, one-to-many vs many-to-many).
- Every table has an id, created_at and updated_at; use foreign keys with explicit on delete behaviour, and unique constraints for natural keys (email, code).
- Add indexes for columns used in filters, joins and sorting; avoid storing derived totals unless they are kept in sync.
- Change the schema through migrations, never by editing tables by hand; migrations must run on an empty and on an existing database.
- Fixed reference lists the product needs (categories, statuses) may be inserted by a migration; never insert made-up business records.
- Money as integer minor units or decimal, never float; timestamps in UTC; enums for fixed status sets.`,
    replaces: [
      `- Start from the entities and their relations; write them down before code (table, key fields, foreign keys, one-to-many vs many-to-many).
- Every table has an id, created_at and updated_at; use foreign keys with explicit on delete behaviour, and unique constraints for natural keys (email, code).
- Add indexes for columns used in filters, joins and sorting; avoid storing derived totals unless they are kept in sync.
- Change the schema through migrations, never by editing tables by hand; migrations must run on an empty and on an existing database.
- Seed realistic data (names, dates spread over months, varied statuses) through a repeatable seed script.
- Money as integer minor units or decimal, never float; timestamps in UTC; enums for fixed status sets.`,
    ],
  },
  {
    seedKey: 'skill.api-backend',
    kind: 'skill',
    name: 'APIs & backend',
    description: 'Predictable REST endpoints with validation, errors and pagination.',
    icon: 'i-ph:plugs-connected',
    tags: ['api', 'backend', 'server'],
    instructions: `- Resource-style routes (GET /orders, POST /orders, GET /orders/:id, PATCH, DELETE) returning JSON.
- Validate every request body and query with a schema (zod in Node, Pydantic in Python) and return 400 with field errors.
- Use correct status codes: 201 on create, 204 on delete, 401 not signed in, 403 not allowed, 404 missing, 409 conflict.
- One error shape everywhere: { error: { code, message, fields? } }; never leak stack traces to clients.
- Paginate lists (limit + cursor or page), support sorting and simple filters; keep handlers thin and put logic in services.
- Keep secrets in environment variables; log requests with an id, not with personal data.`,
  },
  {
    seedKey: 'skill.auth-roles',
    kind: 'skill',
    name: 'Auth & roles',
    description: 'Sign-in, sessions and role-based access done properly.',
    icon: 'i-ph:user-circle-gear',
    tags: ['auth', 'roles', 'permissions'],
    instructions: `- Use the platform's auth (the built-in app backend or a proven library); never hand-roll password storage.
- Define roles and what each may do in one place (a permissions map) and check it on the server for every action.
- Protect routes on the client for UX and on the server for security; scope every query to the records the user may see.
- Sign-in, sign-up, sign-out and "forgot password" flows with clear errors; redirect back to where the user was going.
- The first account becomes the admin, who invites people and assigns roles; never ship demo accounts or shared passwords.
- Admins can invite users and change roles; record who changed what.`,
    replaces: [
      `- Use the platform's auth (the built-in app backend or a proven library); never hand-roll password storage.
- Define roles and what each may do in one place (a permissions map) and check it on the server for every action.
- Protect routes on the client for UX and on the server for security; scope every query to the records the user may see.
- Sign-in, sign-up, sign-out and "forgot password" flows with clear errors; redirect back to where the user was going.
- Seed one demo account per role and show them on the sign-in screen in MVP mode, so every role can be tried.
- Admins can invite users and change roles; record who changed what.`,
    ],
  },
  {
    seedKey: 'skill.payments',
    kind: 'skill',
    name: 'Payments & billing',
    description: 'Checkout, subscriptions and invoices that are safe to ship.',
    icon: 'i-ph:credit-card',
    tags: ['payments', 'billing', 'stripe'],
    instructions: `- Use a hosted checkout from the payment provider (for example Stripe Checkout); card details never touch our code.
- Create payment sessions on the server with amounts taken from the server's price list, never from the client.
- Confirm payments through verified webhooks (check the signature) and make the handler idempotent.
- Keep orders, payments and invoices as separate records with statuses (pending, paid, failed, refunded).
- Show prices with currency, tax and totals clearly; send a receipt; handle failed and cancelled payments in the UI.
- In MVPs, run in the provider's test mode and say so on screen.`,
  },
  {
    seedKey: 'skill.stack-node',
    kind: 'skill',
    name: 'Full stack (Node + Postgres)',
    description: 'Conventions of the default starter: React, Hono API, Drizzle and Postgres.',
    icon: 'i-ph:tree-structure',
    tags: ['node', 'hono', 'drizzle', 'postgres', 'fullstack'],
    instructions: `- Web app in src/ (React, Vite, Tailwind, lucide-react); it reaches the server only through src/lib/api.ts and /api.
- API in server/: one file per resource in server/routes/ with @hono/zod-openapi (createRoute + zod schemas), mounted in server/app.ts; it shows up in /docs automatically.
- Tables in server/db/schema.ts (Drizzle pgTable with id, created_at, updated_at); \`npm run db:generate -- --name <change>\` writes the migration to drizzle/; migrations run on start. Never edit old migrations.
- Postgres from DATABASE_URL in production, PGlite (same SQL) in the preview; no native modules.
- One error shape: { error: { code, message, fields? } } with 400, 404, 409 as appropriate; keep /api/health working.
- Saved data always goes through the API into the database; never localStorage and never hard-coded records.`,
  },
  {
    seedKey: 'skill.fastapi',
    kind: 'skill',
    name: 'FastAPI backend',
    description: 'Python APIs with FastAPI, Pydantic, SQLAlchemy, Alembic and pytest.',
    icon: 'i-ph:lightning',
    tags: ['fastapi', 'python', 'backend'],
    instructions: `- Layout: app/main.py (app, routers under /api, migrations on start), app/routers/*, app/schemas.py (Pydantic), app/models.py (SQLAlchemy 2.0), app/db.py, app/config.py, tests/.
- Pydantic models for every request and response (response_model), separate Create/Update/Read schemas.
- Dependency injection for the database session and the current user; raise HTTPException with clear detail messages; errors leave as { error: { code, message, fields? } }.
- Alembic for migrations in alembic/versions/, never editing old ones; Postgres from DATABASE_URL.
- Enable CORS only for the frontend's origin; settings from environment variables via pydantic-settings; pin packages in requirements.txt.
- pytest with FastAPI's TestClient for the main flows; run with uvicorn --reload in development. Python cannot run in the browser preview: it previews on the project's Railway dev environment.`,
  },
];
