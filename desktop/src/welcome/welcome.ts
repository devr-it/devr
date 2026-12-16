/*
 * Welcome / servers / confirm window. Plain DOM, no framework. All text from servers or links is set with
 * textContent, never as HTML.
 */
import type { SetupState } from '../shared/ipc';

type Validation = { ok: true; url: string; origin: string; insecure: boolean } | { ok: false; error: string };
type Check = { ok: boolean; message: string; url?: string };

interface SetupApi {
  state(): Promise<SetupState>;
  validate(url: string): Promise<Validation>;
  check(url: string): Promise<Check>;
  connect(url: string): Promise<{ ok: boolean; url: string }>;
  remove(url: string): Promise<{ ok: boolean }>;
  close(): Promise<void>;
}

declare global {
  interface Window {
    devrSetup: SetupApi;
  }
}

const api = window.devrSetup;
const app = document.getElementById('app')!;
const INSECURE = 'This connection is not encrypted. Only use it on a network you trust.';

type Props = Record<string, string | boolean | ((e: Event) => void)>;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Node | string | null | false)[]) {
  const el = document.createElement(tag);

  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'function') {
      el.addEventListener(key.replace(/^on/, '').toLowerCase(), value as EventListener);
    } else if (key === 'class') {
      el.className = String(value);
    } else if (typeof value === 'boolean') {
      if (value) {
        el.setAttribute(key, '');
      }

      (el as unknown as Record<string, unknown>)[key] = value;
    } else {
      el.setAttribute(key, value);
    }
  }

  for (const child of children) {
    if (child !== null && child !== false) {
      el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
  }

  return el;
}

function header(title: string, lede: string) {
  return h(
    'header',
    {},
    h('img', { class: 'mark', src: '../logo.svg', alt: '', width: '56', height: '56' }),
    h('h1', {}, title),
    h('p', { class: 'lede' }, lede),
  );
}

/** Status line under a URL field. */
function statusLine() {
  const el = h('div', { class: 'status', role: 'status' });

  return {
    el,
    set(kind: '' | 'ok' | 'warn' | 'error' | 'busy', text: string) {
      el.className = `status ${kind === 'busy' ? '' : kind}`;
      el.replaceChildren(...(kind === 'busy' ? [h('span', { class: 'spinner' }), text] : [text]));
    },
  };
}

/**
 * URL field + Check button. Live validation as you type, health check on demand.
 * Returns verify(), which validates and checks; resolves to the normalized URL when it is a Devr server.
 */
function serverField(initial = '', onEnter?: () => void) {
  const input = h('input', {
    type: 'url',
    placeholder: 'https://devr.your-company.com',
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-label': 'Server address',
  }) as HTMLInputElement;
  input.value = initial;

  const status = statusLine();
  let checkedUrl: string | null = null;

  const showValidation = async () => {
    checkedUrl = null;

    if (!input.value.trim()) {
      status.set('', '');
      return null;
    }

    const v = await api.validate(input.value);

    if (!v.ok) {
      status.set('error', v.error);
      return null;
    }

    status.set(v.insecure ? 'warn' : '', v.insecure ? INSECURE : '');

    return v;
  };

  const verify = async (): Promise<string | null> => {
    const v = await showValidation();

    if (!v) {
      if (!input.value.trim()) {
        status.set('error', 'Enter the address of your Devr server.');
      }

      return null;
    }

    if (checkedUrl === v.url) {
      return checkedUrl;
    }

    checkButton.disabled = true;
    status.set('busy', 'Checking…');
    const result = await api.check(v.url);
    checkButton.disabled = false;

    if (!result.ok) {
      status.set('error', result.message);
      return null;
    }

    checkedUrl = v.url;
    status.set(v.insecure ? 'warn' : 'ok', v.insecure ? `${result.message} ${INSECURE}` : result.message);

    return v.url;
  };

  const checkButton = h('button', { class: 'btn', type: 'button', onclick: () => void verify() }, 'Check') as HTMLButtonElement;

  input.addEventListener('input', () => void showValidation());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onEnter ? onEnter() : void verify();
    }
  });

  if (initial) {
    void showValidation();
  }

  return { input, el: h('div', { class: 'custom' }, h('div', { class: 'field' }, input, checkButton), status.el), verify };
}

function welcome(state: SetupState) {
  const field = serverField('', () => void submit());
  const continueButton = h('button', { class: 'btn primary', type: 'button', onclick: () => void submit() }, 'Continue') as HTMLButtonElement;

  async function submit() {
    continueButton.disabled = true;

    try {
      const url = await field.verify();

      if (url) {
        await api.connect(url);
      }
    } finally {
      continueButton.disabled = false;
    }
  }

  queueMicrotask(() => field.input.focus());

  return [
    header(
      'Welcome to Devr',
      'Enter your team’s Devr address, for example https://devr.yourcompany.com. You can add more any time in Settings.',
    ),
    h('div', { class: 'options' }, field.el),
    h('footer', {}, h('span', { class: 'hint' }, `Version ${state.version}`), continueButton),
  ];
}

function servers(state: SetupState) {
  const rows = state.servers.map((s) =>
    h(
      'div',
      { class: 'row' },
      h('div', { class: 'meta' }, h('div', { class: 'name' }, s.name), h('div', { class: 'url' }, s.insecure ? `${s.url} · not encrypted` : s.url)),
      s.url === state.current
        ? h('span', { class: 'current' }, 'In use')
        : h('button', { class: 'btn', type: 'button', onclick: () => void api.connect(s.url) }, 'Switch'),
      h(
        'button',
        {
          class: 'btn quiet',
          type: 'button',
          title: `Remove ${s.name}`,
          'aria-label': `Remove ${s.name}`,
          onclick: async () => {
            await api.remove(s.url);
            await render();
          },
        },
        'Remove',
      ),
    ),
  );

  const field = serverField('', () => void add());
  const addButton = h('button', { class: 'btn primary', type: 'button', onclick: () => void add() }, 'Add and Connect') as HTMLButtonElement;

  async function add() {
    addButton.disabled = true;

    try {
      const url = await field.verify();

      if (url) {
        await api.connect(url);
      }
    } finally {
      addButton.disabled = false;
    }
  }

  return [
    header('Servers', 'Connect to any Devr server your team runs.'),
    rows.length ? h('div', { class: 'list' }, ...rows) : null,
    h('p', { class: 'section-title' }, 'Add a server'),
    field.el,
    h(
      'footer',
      {},
      h('button', { class: 'btn', type: 'button', onclick: () => void api.close() }, 'Done'),
      addButton,
    ),
  ];
}

function confirm(state: SetupState) {
  const url = state.pendingUrl;

  if (!url) {
    return servers(state);
  }

  const status = statusLine();
  status.el.style.textAlign = 'center';
  const insecure = url.startsWith('http:');

  if (insecure) {
    status.set('warn', INSECURE);
  }

  const connectButton = h(
    'button',
    {
      class: 'btn primary',
      type: 'button',
      onclick: async () => {
        connectButton.disabled = true;
        status.set('busy', 'Checking…');
        const result = await api.check(url);

        if (!result.ok) {
          status.set('error', result.message);
          connectButton.disabled = false;
          return;
        }

        await api.connect(url);
      },
    },
    'Connect',
  ) as HTMLButtonElement;

  return [
    header('Connect to this server?', 'A link asked Devr to connect to a different server.'),
    h('div', { class: 'target' }, url),
    h('p', { class: 'note' }, 'Only continue if you know and trust this server. Devr checks it before connecting.'),
    status.el,
    h('footer', {}, h('button', { class: 'btn', type: 'button', onclick: () => void api.close() }, 'Cancel'), connectButton),
  ];
}

async function render() {
  const state = await api.state();
  mode = state.mode;
  document.body.dataset.platform = state.platform;
  const view = state.mode === 'confirm' ? confirm(state) : state.mode === 'servers' ? servers(state) : welcome(state);
  app.replaceChildren(...view.filter((n): n is HTMLElement => !!n));
}

let mode: SetupState['mode'] = 'welcome';

document.addEventListener('keydown', (e) => {
  // On first launch there is nothing behind this window, so Escape does not close it.
  if (e.key === 'Escape' && mode !== 'welcome') {
    void api.close();
  }
});

void render();
