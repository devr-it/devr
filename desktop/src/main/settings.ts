/*
 * Settings kept in <userData>/settings.json: saved servers, the current one, and the window position.
 * Written atomically (temp file then rename). No Electron import, so it is unit-tested.
 */
import fs from 'node:fs';
import path from 'node:path';
import { validateServerUrl } from './url';

export interface SavedServer {
  url: string;
  /** Shown in menus. Defaults to the host name. */
  name: string;
}

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

export interface SettingsData {
  version: 1;
  servers: SavedServer[];
  currentServer: string | null;
  window?: WindowBounds;
}

const EMPTY: SettingsData = { version: 1, servers: [], currentServer: null };

export class Settings {
  private data: SettingsData;

  constructor(private readonly file: string) {
    this.data = this.load();
  }

  private load(): SettingsData {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<SettingsData>;
      const servers = Array.isArray(parsed.servers)
        ? parsed.servers.flatMap((s) => {
            const v = validateServerUrl(String(s?.url ?? ''));
            return v.ok ? [{ url: v.url, name: typeof s?.name === 'string' && s.name ? s.name : defaultName(v.url) }] : [];
          })
        : [];
      const current = servers.find((s) => s.url === parsed.currentServer)?.url ?? null;

      return { version: 1, servers, currentServer: current, window: sanitizeBounds(parsed.window) };
    } catch {
      return structuredClone(EMPTY);
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  get servers(): readonly SavedServer[] {
    return this.data.servers;
  }

  get currentServer(): string | null {
    return this.data.currentServer;
  }

  get windowBounds(): WindowBounds | undefined {
    return this.data.window;
  }

  /** Adds (or keeps) a server and makes it current. Returns the normalized URL. */
  connect(url: string, name?: string): string {
    const v = validateServerUrl(url);

    if (!v.ok) {
      throw new Error(v.error);
    }

    if (!this.data.servers.some((s) => s.url === v.url)) {
      this.data.servers.push({ url: v.url, name: name?.trim() || defaultName(v.url) });
    }

    this.data.currentServer = v.url;
    this.save();

    return v.url;
  }

  remove(url: string): void {
    this.data.servers = this.data.servers.filter((s) => s.url !== url);

    if (this.data.currentServer === url) {
      this.data.currentServer = this.data.servers[0]?.url ?? null;
    }

    this.save();
  }

  setWindowBounds(bounds: WindowBounds): void {
    this.data.window = sanitizeBounds(bounds);
    this.save();
  }
}

export function defaultName(url: string): string {
  try {
    const u = new URL(url);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return url;
  }
}

function sanitizeBounds(b: unknown): WindowBounds | undefined {
  if (!b || typeof b !== 'object') {
    return undefined;
  }

  const v = b as WindowBounds;
  const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : undefined);
  const width = num(v.width);
  const height = num(v.height);

  if (!width || !height || width < 400 || height < 300) {
    return undefined;
  }

  return { x: num(v.x), y: num(v.y), width, height, maximized: v.maximized === true };
}
