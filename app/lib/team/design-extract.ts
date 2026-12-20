/*
 * Pulls design facts out of brand material (CSS, SCSS, Tailwind configs, token
 * JSON, HTML, SVG logos): the colours with how often and under which names they
 * appear, font families and corner radii. The facts ground the AI so it uses the
 * brand's real values instead of guessing. Pure functions, no I/O.
 */

export interface ColorFact {
  hex: string;
  count: number;
  names: string[];
}

export interface DesignFacts {
  colors: ColorFact[];
  fonts: string[];
  radii: number[];
  sources: string[];
}

const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z])/g;
const RGB = /rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+[\d.%]+)?\s*\)/g;

const HSL =
  /hsla?\(\s*(\d{1,3}(?:\.\d+)?)(?:deg)?[\s,]+(\d{1,3}(?:\.\d+)?)%[\s,]+(\d{1,3}(?:\.\d+)?)%(?:[\s,/]+[\d.%]+)?\s*\)/g;

// "--brand-primary: #123456", "primary: '#123456'", "\"primary\": { \"value\": \"#123456\" }"
const NAMED =
  /(--[\w-]+|[A-Za-z_][\w-]*|"[\w\s.-]+"|'[\w\s.-]+')\s*[:=]\s*(?:\{\s*"?(?:value|\$value)"?\s*:\s*)?["']?(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\))/g;

const FONT_FAMILY = /font-family\s*:\s*([^;}{\n]+)/gi;
const FONT_FACE = /@font-face\s*{[^}]*?font-family\s*:\s*["']?([^;"'}]+)/gi;
const GOOGLE_FONT = /fonts\.googleapis\.com\/css2?\?([^"')\s]+)/gi;
const TAILWIND_FONT = /(?:fontFamily|font)\s*:\s*{([^}]*)}/g;
const RADIUS = /(?:border-radius|borderRadius|radius)["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)(px|rem)?/gi;
const RADIUS_BLOCK = /borderRadius\s*:\s*{([^}]*)}/g;
const SIZE = /(\d+(?:\.\d+)?)(px|rem)/g;

const GENERIC_FONTS = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'inherit',
  'initial',
  'unset',
  '-apple-system',
  'blinkmacsystemfont',
  'segoe ui',
  'helvetica',
  'helvetica neue',
  'arial',
  'apple color emoji',
  'segoe ui emoji',
  'segoe ui symbol',
  'noto color emoji',
  'cursive',
  'fantasy',
  'var',
]);

function toHex(value: number) {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, '0');
}

function hslToHex(h: number, s: number, l: number) {
  const sat = s / 100;
  const light = l / 100;
  const a = sat * Math.min(light, 1 - light);

  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };

  return `#${toHex(f(0) * 255)}${toHex(f(8) * 255)}${toHex(f(4) * 255)}`.toUpperCase();
}

/** Any CSS colour literal we recognise, as #RRGGBB (alpha dropped); null otherwise. */
export function normalizeColor(raw: string): string | null {
  const value = raw.trim();

  if (value.startsWith('#')) {
    const hex = value.slice(1);

    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      return `#${hex
        .split('')
        .map((char) => char + char)
        .join('')}`.toUpperCase();
    }

    if (/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(hex)) {
      return `#${hex.slice(0, 6)}`.toUpperCase();
    }

    return null;
  }

  RGB.lastIndex = 0;

  const rgb = RGB.exec(value);

  if (rgb) {
    return `#${toHex(+rgb[1])}${toHex(+rgb[2])}${toHex(+rgb[3])}`.toUpperCase();
  }

  HSL.lastIndex = 0;

  const hsl = HSL.exec(value);

  return hsl ? hslToHex(+hsl[1], +hsl[2], +hsl[3]) : null;
}

function cleanName(name: string) {
  return name
    .replace(/^["']|["']$/g, '')
    .replace(/^--/, '')
    .trim()
    .slice(0, 40);
}

function cleanFont(raw: string) {
  return raw
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\s*!important$/, '')
    .trim();
}

export class FactCollector {
  #colors = new Map<string, ColorFact>();
  #fonts = new Map<string, number>();
  #radii = new Map<number, number>();
  #sources: string[] = [];

  #addColor(hex: string | null, name?: string) {
    if (!hex) {
      return;
    }

    const fact = this.#colors.get(hex) ?? { hex, count: 0, names: [] };
    fact.count += 1;

    if (name && !fact.names.includes(name) && fact.names.length < 6) {
      fact.names.push(name);
    }

    this.#colors.set(hex, fact);
  }

  #addFont(name: string, weight = 1) {
    const font = cleanFont(name);

    if (!font || font.length > 48 || GENERIC_FONTS.has(font.toLowerCase()) || /^var\(|^\$|[{}()]/.test(font)) {
      return;
    }

    this.#fonts.set(font, (this.#fonts.get(font) ?? 0) + weight);
  }

  /** Reads one text file (CSS, SCSS, JS/TS config, JSON tokens, HTML, SVG, Markdown). */
  addText(path: string, text: string) {
    const sample = text.length > 400_000 ? text.slice(0, 400_000) : text;
    this.#sources.push(path);

    for (const match of sample.matchAll(NAMED)) {
      this.#addColor(normalizeColor(match[2]), cleanName(match[1]));
    }

    for (const match of sample.matchAll(HEX)) {
      this.#addColor(normalizeColor(match[0]));
    }

    for (const match of sample.matchAll(RGB)) {
      this.#addColor(normalizeColor(match[0]));
    }

    for (const match of sample.matchAll(HSL)) {
      this.#addColor(normalizeColor(match[0]));
    }

    for (const match of sample.matchAll(FONT_FACE)) {
      this.#addFont(match[1], 3);
    }

    for (const match of sample.matchAll(FONT_FAMILY)) {
      // The first family in a stack is the intended one; the rest are fallbacks.
      this.#addFont(match[1].split(',')[0] ?? '', 1);
    }

    for (const match of sample.matchAll(GOOGLE_FONT)) {
      for (const family of match[1].split('&').filter((part) => part.startsWith('family='))) {
        this.#addFont(decodeURIComponent(family.slice(7).split(':')[0]).replace(/\+/g, ' '), 3);
      }
    }

    for (const match of sample.matchAll(TAILWIND_FONT)) {
      for (const family of match[1].matchAll(/\[\s*["']([^"']+)["']/g)) {
        this.#addFont(family[1], 3);
      }
    }

    const addRadius = (amount: string, unit?: string) => {
      const value = Math.round(Number(amount) * (unit === 'rem' ? 16 : 1));

      if (value > 0 && value <= 48) {
        this.#radii.set(value, (this.#radii.get(value) ?? 0) + 1);
      }
    };

    for (const match of sample.matchAll(RADIUS)) {
      addRadius(match[1], match[2]);
    }

    for (const block of sample.matchAll(RADIUS_BLOCK)) {
      for (const match of block[1].matchAll(SIZE)) {
        addRadius(match[1], match[2]);
      }
    }
  }

  facts(): DesignFacts {
    return {
      colors: [...this.#colors.values()]
        .sort((a, b) => b.names.length - a.names.length || b.count - a.count)
        .slice(0, 32),
      fonts: [...this.#fonts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([font]) => font),
      radii: [...this.#radii.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([radius]) => radius),
      sources: this.#sources.slice(0, 40),
    };
  }
}

export function factsSummary(facts: DesignFacts): string {
  if (!facts.colors.length && !facts.fonts.length && !facts.radii.length) {
    return '';
  }

  const colors = facts.colors
    .map((color) => `${color.hex} ×${color.count}${color.names.length ? ` (${color.names.join(', ')})` : ''}`)
    .join('\n');

  return [
    facts.colors.length ? `Colours found (most named / most used first):\n${colors}` : '',
    facts.fonts.length ? `Fonts found: ${facts.fonts.join(', ')}` : '',
    facts.radii.length ? `Corner radii found (px, most used first): ${facts.radii.join(', ')}` : '',
    facts.sources.length ? `Read from: ${facts.sources.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/* ---------- contrast (WCAG) ---------- */

function luminance(hex: string) {
  const channel = (index: number) => {
    const value = parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrastRatio(a: string, b: string) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
