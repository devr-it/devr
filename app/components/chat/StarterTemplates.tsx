import type { Template } from '~/types/template';
import { STARTER_TEMPLATES } from '~/utils/constants';

const iconLook = [
  'inline-block w-8 h-8 text-4xl transition-all',
  'grayscale hover:grayscale-0 hover:text-accent-500',
  'dark:text-white dark:opacity-50 dark:hover:opacity-100 dark:hover:text-accent-400',
].join(' ');

function starterHref(entry: Template) {
  return `/starter?template=${encodeURIComponent(entry.name)}`;
}

/** Collapsible row of framework icons; each one opens a blank app built on that template. */
export default function StarterTemplates() {
  return (
    <details className="group mx-auto flex flex-col items-center">
      <summary className="cursor-pointer list-none select-none text-center text-[13px] text-devr-elements-textTertiary transition-colors hover:text-devr-elements-textPrimary">
        <span className="inline-flex items-center gap-1">
          Blank app from a framework template
          <span aria-hidden className="i-ph:caret-down text-xs transition-transform group-open:rotate-180" />
        </span>
      </summary>
      <nav className="mt-4 flex max-w-full flex-wrap items-center justify-center gap-4">
        {STARTER_TEMPLATES.map((entry) => (
          <a
            key={entry.name}
            className="items-center justify-center"
            href={starterHref(entry)}
            aria-label={`Start a blank ${entry.label} app`}
          >
            <span className={`${entry.icon} ${iconLook}`} title={entry.label} />
          </a>
        ))}
      </nav>
    </details>
  );
}
