import type { BuildRuntime } from './build-sections';
import type { DesignScheme as Scheme } from '~/types/design-scheme';

/** What the system prompt is built from. */
export type PromptOptions = {
  cwd: string;
  allowedHtmlElements: Array<string>;
  modificationTagName: string;

  /** The colours and fonts the user picked, if any. */
  designScheme?: Scheme;

  /** Use the native project tools instead of artifact markup. */
  projectTools?: boolean;

  /** Where the project runs; decides what the prompt says the AI can install and run. */
  runtime?: BuildRuntime;
};
