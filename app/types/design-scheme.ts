/*
 * The look a person picks for the app being built (palette, fonts, finishing
 * touches). It travels with each chat request and is written into the prompt.
 */

export interface DesignScheme {
  /** Colour per role name, e.g. `{ primary: '#9E7FFF' }`. */
  palette: Record<string, string>;

  /** Keys from `designFeatures`. */
  features: string[];

  /** Keys from `designFonts`; the first is the main font. */
  font: string[];
}

/** One palette slot: its key, its name in the dialog, the hint beside its swatch and its starting colour. */
type PaletteSlot = { key: string; label: string; description: string; starts: string };

/** Each colour in the palette, in the order the dialog lists them. */
export const paletteRoles: PaletteSlot[] = [
  ['primary', 'Primary', '#9E7FFF', 'The brand colour: main buttons, active links and the controls people press most'],
  [
    'secondary',
    'Secondary',
    '#38bdf8',
    'Backs up the brand colour: secondary buttons, idle states and supporting details',
  ],
  ['accent', 'Accent', '#f472b6', 'Draws the eye: badges, alerts, focus rings and calls to action'],
  ['background', 'Background', '#171717', 'Behind everything: the base colour of the whole page or app'],
  ['surface', 'Surface', '#262626', 'Raised areas such as cards, dialogs, menus and panels that sit on the background'],
  ['text', 'Text', '#FFFFFF', 'Main reading colour: headings, paragraphs and anything people need to read'],
  ['textSecondary', 'Text Secondary', '#A3A3A3', 'Quieter text: captions, placeholders, dates and side notes'],
  ['border', 'Border', '#2F2F2F', 'Lines between things: field outlines, dividers and table rules'],
  ['success', 'Success', '#10b981', 'Good news: confirmations, finished steps and positive figures'],
  ['warning', 'Warning', '#f59e0b', 'Needs a look: cautions, pending steps and things waiting on someone'],
  ['error', 'Error', '#ef4444', 'Something went wrong: failures, invalid fields and destructive actions'],
].map(([key, label, starts, description]) => ({ key, label, description, starts }));

/** What a new chat starts with: every palette slot at its starting colour, rounded corners, a sans font. */
export const defaultDesignScheme: DesignScheme = {
  palette: Object.fromEntries(paletteRoles.map((slot) => [slot.key, slot.starts])),
  features: ['rounded'],
  font: ['sans-serif'],
};

const keyed = (pairs: string[][]) => pairs.map(([key, label]) => ({ key, label }));

/** Optional finishing touches, toggled on and off. */
export const designFeatures = keyed([
  ['rounded', 'Rounded Corners'],
  ['border', 'Subtle Border'],
  ['gradient', 'Gradient Accent'],
  ['shadow', 'Soft Shadow'],
  ['frosted-glass', 'Frosted Glass'],
]);

/** Generic font families; each option previews itself as "Aa". */
export const designFonts = keyed([
  ['sans-serif', 'Sans Serif'],
  ['serif', 'Serif'],
  ['monospace', 'Monospace'],
  ['cursive', 'Cursive'],
  ['fantasy', 'Fantasy'],
]).map((family) => ({ ...family, preview: 'Aa' }));
