/*
 * The record the preview sends back when someone picks an element in visual
 * edit mode. Picking runs inside the preview frame (lib/visual-editor) and is
 * wired up by useVisualEditor; this module is only the shared shape that the
 * chat, the composer and the workbench hand to each other.
 */

/** Where the element sits in the preview, in CSS pixels. */
export interface ElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
  top: number;
  left: number;
}

/** CSS property name to value. */
type StyleMap = Record<string, string>;

/**
 * Plain text facts about the node: `displayText` is the short label shown in
 * the composer, `className` may be shortened for display, `id` and
 * `textContent` are copied as they are.
 */
type NodeFacts = Record<'displayText' | 'tagName' | 'className' | 'id' | 'textContent', string>;

/** Things the picker can only sometimes work out. */
type Locator = Partial<{
  /** The full class attribute, present when `className` was shortened. */
  classAttr: string;

  /** A selector that finds the node again. */
  selector: string;

  /** Ancestors down to the node, for display. */
  elementPath: string;
  hasChildElements: boolean;
}>;

/** The node's own style attribute, split into values and `!important` flags. */
type OwnStyle = Partial<Record<'inlineStyles' | 'inlineStylePriorities', StyleMap>>;

export type ElementInfo = NodeFacts &
  Locator &
  OwnStyle & {
    /** Computed styles worth editing. */
    styles: StyleMap;

    /** Edits made in the visual editor that have not reached the code yet. */
    visualEdits?: { property: string; value: string }[];
    rect: ElementRect;
  };
