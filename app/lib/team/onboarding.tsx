/*
 * (.tsx so UnoCSS scans the icon class names below.)
 *
 * First-project onboarding: the starter ideas on the empty home screen and
 * the short welcome tour. Each person sees the tour once; dismissing it on
 * any step counts as seen.
 */

export interface StarterIdea {
  id: string;
  icon: string;
  title: string;
  summary: string;

  /** What goes into the prompt box when the card is picked. */
  prompt: string;
}

export const STARTER_IDEAS: StarterIdea[] = [
  {
    id: 'requests',
    icon: 'i-ph:check-square-offset',
    title: 'Team requests',
    summary: 'Submit, approve and track requests with a clear history.',
    prompt:
      'Build a team requests app: people submit a request with a title, amount and attachment; their manager approves or rejects it with a comment; finance sees approved requests to pay. Show a status history for every request and a "waiting on me" list for each person.',
  },
  {
    id: 'bookings',
    icon: 'i-ph:calendar-check',
    title: 'Room bookings',
    summary: 'Book rooms by time slot, with no double bookings.',
    prompt:
      'Build a meeting room booking app: people pick a room and a time slot for today or the week ahead, see who booked what, and cancel their own bookings. Admins add rooms with a name and number of seats. Never allow two bookings in the same room at the same time.',
  },
  {
    id: 'crm',
    icon: 'i-ph:address-book',
    title: 'Customer tracker',
    summary: 'A light CRM: customers, deals by stage and follow-ups.',
    prompt:
      'Build a simple customer tracker: companies and their contacts, deals moving through stages (lead, talking, proposal, won, lost) on a board, notes on every call, and a list of follow-ups due this week for each salesperson.',
  },
  {
    id: 'inventory',
    icon: 'i-ph:package',
    title: 'Stock and orders',
    summary: 'Products, stock levels and low-stock alerts.',
    prompt:
      'Build an inventory app: products with SKU, price and stock per location; record stock coming in and going out; highlight products below their minimum level; and a dashboard of stock value and the fastest-moving products this month.',
  },
  {
    id: 'onboarding',
    icon: 'i-ph:user-plus',
    title: 'New hire onboarding',
    summary: 'Checklists for every new joiner, owned by each team.',
    prompt:
      'Build a new hire onboarding app: HR adds a new joiner with a start date and team; each team owns a checklist of tasks (laptop, accounts, intro meetings) that is copied for every new joiner; owners tick tasks off and everyone sees progress at a glance.',
  },
  {
    id: 'feedback',
    icon: 'i-ph:chat-centered-text',
    title: 'Feedback board',
    summary: 'Collect ideas, vote on them and share the roadmap.',
    prompt:
      'Build a feedback board: people post ideas with a title and description, vote and comment on them; admins set a status (new, planned, in progress, done) and the board can be sorted by votes or newest. Include a public roadmap view grouped by status.',
  },
];

export const TOUR_STEPS = [
  {
    id: 'describe',
    target: '[data-tour="composer"]',
    title: 'Describe your app',
    body: 'Write what you need in plain words, as you would to a colleague. Devr plans it, builds it and runs it.',
  },
  {
    id: 'ideas',
    target: '[data-tour="ideas"]',
    title: 'Or start from an idea',
    body: 'Pick a card to fill the box with a ready-made description. Change any part of it before you send.',
  },
  {
    id: 'everywhere',
    target: '[data-tour="rail"]',
    title: 'Everything is one key away',
    body: 'Your projects, apps and team live in the menu. Press ⌘K to jump anywhere, or ? to see every shortcut.',
  },
] as const;

const TOUR_KEY_PREFIX = 'devr_tour_v1:';

/** The storage key for one person's tour state (by email, lower-cased). */
export function tourStorageKey(email: string): string {
  return `${TOUR_KEY_PREFIX}${email.trim().toLowerCase()}`;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function hasSeenTour(storage: StorageLike | undefined, email: string): boolean {
  try {
    return Boolean(storage?.getItem(tourStorageKey(email)));
  } catch {
    // Storage blocked: don't nag on every visit.
    return true;
  }
}

export function markTourSeen(storage: StorageLike | undefined, email: string): void {
  try {
    storage?.setItem(tourStorageKey(email), new Date().toISOString());
  } catch {
    // Private browsing: the tour may show again next time.
  }
}

export function resetTour(storage: StorageLike | undefined, email: string): void {
  try {
    storage?.removeItem(tourStorageKey(email));
  } catch {
    // Nothing to reset.
  }
}

/** Ask the home screen to show the tour again (from the command palette). */
export const START_TOUR_EVENT = 'devr:start-tour';
