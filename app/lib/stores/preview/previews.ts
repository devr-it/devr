import { atom } from 'nanostores';
import { applyPortEvent, previewIdFromUrl, previewIds, withReadiness, type PreviewInfo } from './preview-ports';
import type { ProjectRuntime } from '~/lib/devr-runtime/types';
import { createScopedLogger } from '~/utils/logger';

export type { PreviewInfo } from './preview-ports';

const log = createScopedLogger('Previews');

let active: PreviewsStore | undefined;

type Update = { type: 'state-change' | 'file-change'; previewId: string; timestamp: number };

export class PreviewsStore {
  readonly previews = atom<PreviewInfo[]>([]);
  #channel?: BroadcastChannel;
  #seen = new Map<string, number>();
  #reloads = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(runtime: Promise<ProjectRuntime>) {
    active = this;

    if (typeof BroadcastChannel === 'function') {
      try {
        this.#channel = new BroadcastChannel('preview-updates');

        this.#channel.onmessage = ({ data }: MessageEvent<Partial<Update> | null>) => {
          if (data?.type !== 'file-change') {
            return;
          }

          const { previewId, timestamp } = data;

          if (typeof previewId !== 'string' || typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
            return;
          }

          if (timestamp <= (this.#seen.get(previewId) ?? 0)) {
            return;
          }

          this.#seen.set(previewId, timestamp);
          this.refreshPreview(previewId);
        };
      } catch (reason) {
        log.warn('Preview updates between tabs are unavailable', reason);
      }
    }

    void runtime
      .then((host) => {
        host.on('server-ready', (_, address) => this.broadcastUpdate(address));
        host.on('port', (port, state, address) => {
          this.previews.set(applyPortEvent(this.previews.get(), port, state, address));

          if (state === 'open') {
            this.broadcastUpdate(address);
          }
        });
      })
      .catch((error) => log.error('Project runtime failed to start; no previews', error));
  }

  getPreviewId = previewIdFromUrl;

  #send(previewId: string, type: Update['type']) {
    const timestamp = Math.max(Date.now(), (this.#seen.get(previewId) ?? 0) + 1);
    this.#seen.set(previewId, timestamp);
    this.#channel?.postMessage({ type, previewId, timestamp });
  }
  broadcastStateChange(id: string) {
    this.#send(id, 'state-change');
  }
  broadcastFileChange(id: string) {
    this.#send(id, 'file-change');
  }
  broadcastUpdate(address: string) {
    const id = this.getPreviewId(address);

    if (id) {
      this.broadcastFileChange(id);
    }
  }

  refreshAllPreviews() {
    for (const id of previewIds(this.previews.get())) {
      this.broadcastFileChange(id);
    }
  }

  refreshPreview(id: string) {
    clearTimeout(this.#reloads.get(id));

    const timer = setTimeout(() => {
      if (!this.previews.get().some(({ baseUrl }) => this.getPreviewId(baseUrl) === id)) {
        this.#reloads.delete(id);
        return;
      }

      this.previews.set(withReadiness(this.previews.get(), id, false));

      const restore = () => {
        // A reset or newer refresh owns the next frame now.
        if (this.#reloads.get(id) !== timer) {
          return;
        }

        this.#reloads.delete(id);
        this.previews.set(withReadiness(this.previews.get(), id, true));
      };

      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(restore);
      } else {
        setTimeout(restore, 16);
      }
    }, 300);
    this.#reloads.set(id, timer);
  }

  reset() {
    for (const timer of this.#reloads.values()) {
      clearTimeout(timer);
    }
    this.#reloads.clear();
    this.#seen.clear();
    this.previews.set([]);
  }
}

export function usePreviewStore() {
  return active ?? new PreviewsStore(new Promise<ProjectRuntime>(() => undefined));
}
