/*
 * The servers a project is running, as the preview shows them.
 *
 * The project runtime (in this page, or a Devr Sandbox behind the same
 * interface) reports ports opening and closing; this store keeps the list.
 * Tabs showing the same project tell each other over a BroadcastChannel
 * when files change, so a preview open in another tab reloads too.
 */
import { atom as listAtom } from 'nanostores';
import { applyPortEvent, previewIds, previewIdFromUrl, withReadiness, type PreviewInfo } from './preview-ports';
import type { ProjectRuntime as Runtime } from '~/lib/devr-runtime/types';
import { createScopedLogger as scopedLogger } from '~/utils/logger';

export type { PreviewInfo } from './preview-ports';

const logger = scopedLogger('Previews');

/** Channel name shared with the standalone preview page (routes/projectRuntime.preview.$id). */
const CHANNEL_NAME = 'preview-updates';

/** Saves often come in bursts; one reload after the last of them is enough. */
const REFRESH_DELAY_MS = 300;

interface PreviewMessage {
  type: 'file-change' | 'state-change';
  previewId: string;
  timestamp: number;
}

function openChannel(): BroadcastChannel | undefined {
  if (typeof BroadcastChannel !== 'function') {
    return undefined;
  }

  try {
    return new BroadcastChannel(CHANNEL_NAME);
  } catch (error) {
    logger.warn('Preview updates between tabs are unavailable', error);
    return undefined;
  }
}

function nextFrame(callback: () => void) {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(callback);
  } else {
    setTimeout(callback, 16);
  }
}

function isPreviewMessage(data: unknown): data is PreviewMessage {
  const message = data as Partial<PreviewMessage> | null;
  return typeof message?.previewId === 'string' && typeof message.timestamp === 'number';
}

/** The store most recently connected to a runtime; see usePreviewStore. */
let current: PreviewsStore | null = null;

export class PreviewsStore {
  /** Every server the project has open, in port order. */
  previews = listAtom<Array<PreviewInfo>>([]);

  #channel = openChannel();

  /** Newest change time seen per preview, from this tab or another. */
  #seenAt = new Map<string, number>();
  #pendingRefresh = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(runtime: Promise<Runtime>) {
    current = this;

    if (this.#channel) {
      this.#channel.onmessage = (event: MessageEvent) => this.#receive(event.data);
    }

    void this.#follow(runtime);
  }

  async #follow(runtime: Promise<Runtime>) {
    let container: Runtime;

    try {
      container = await runtime;
    } catch (error) {
      logger.error('Project runtime failed to start; no previews', error);
      return;
    }

    container.on('server-ready', (_port, url) => this.broadcastUpdate(url));

    container.on('port', (port, type, url) => {
      this.previews.set(applyPortEvent(this.previews.get(), port, type, url));

      if (type !== 'open') {
        return;
      }

      this.broadcastUpdate(url);
    });
  }

  #receive(data: unknown) {
    if (!isPreviewMessage(data) || data.type !== 'file-change') {
      return;
    }

    const { previewId, timestamp } = data;

    if (timestamp <= (this.#seenAt.get(previewId) ?? 0)) {
      return; // stale or already handled
    }

    this.#seenAt.set(previewId, timestamp);
    this.refreshPreview(previewId);
  }

  #post(type: PreviewMessage['type'], previewId: string) {
    const message: PreviewMessage = { type, previewId, timestamp: Date.now() };
    this.#seenAt.set(previewId, message.timestamp);
    this.#channel?.postMessage(message);
  }

  /** The preview name of an address: in-browser runtime id or sandbox host; see previewIdFromUrl. */
  getPreviewId(address: string) {
    return previewIdFromUrl(address);
  }

  /** Tells other tabs this preview's state changed. */
  broadcastStateChange(id: string): void {
    this.#post('state-change', id);
  }

  /** Tells other tabs this preview's files changed, so they reload it. */
  broadcastFileChange(id: string): void {
    this.#post('file-change', id);
  }

  /** Tells other tabs the server at `address` has new content. */
  broadcastUpdate(address: string): void {
    const id = previewIdFromUrl(address);

    if (id !== null && id !== '') {
      this.#post('file-change', id);
    }
  }

  /** Marks the preview not ready and ready again on the next frame, once saves settle. */
  refreshPreview(id: string): void {
    clearTimeout(this.#pendingRefresh.get(id));

    const setReady = (ready: boolean) => this.previews.set(withReadiness(this.previews.get(), id, ready));

    const reload = () => {
      this.#pendingRefresh.delete(id);

      const shown = this.previews.get().some(({ baseUrl }) => previewIdFromUrl(baseUrl) === id);

      if (shown) {
        setReady(false);
        nextFrame(() => setReady(true));
      }
    };

    this.#pendingRefresh.set(id, setTimeout(reload, REFRESH_DELAY_MS));
  }

  /** Asks every other tab to reload each running preview, in-browser and sandbox alike. */
  refreshAllPreviews(): void {
    previewIds(this.previews.get()).forEach((id) => this.broadcastFileChange(id));
  }

  /** Forgets every preview and cancels reloads still waiting (project closed). */
  reset(): void {
    this.#pendingRefresh.forEach((waiting) => clearTimeout(waiting));
    this.#pendingRefresh.clear();
    this.#seenAt.clear();
    this.previews.set(new Array<PreviewInfo>());
  }
}

/**
 * The previews of the open project, for components that have no workbench
 * at hand. It is the store the workbench connected to the runtime; before
 * one exists, an idle store whose list stays empty.
 */
export function usePreviewStore(): PreviewsStore {
  return current ?? new PreviewsStore(new Promise<Runtime>(() => undefined));
}
