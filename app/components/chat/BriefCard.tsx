import { memo, useState } from 'react';
import { briefSections } from '~/lib/team/brief';

/** The product brief Devr wrote from a rough request: what it is building. */
export const BriefCard = memo(({ markdown }: { markdown: string }) => {
  const [open, setOpen] = useState(false);
  const { title, summary, sections } = briefSections(markdown);
  const shown = open ? sections : sections.slice(0, 1);

  return (
    <section
      className="rounded-xl border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4 shadow-sm"
      aria-label="Product brief"
    >
      <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-devr-elements-textTertiary">
        <span className="i-ph:sparkle text-sm" aria-hidden="true" />
        What Devr is building
      </div>
      <h3 className="mt-1.5 text-[15px] font-semibold text-devr-elements-textPrimary">{title}</h3>
      {summary && <p className="mt-1 text-sm text-devr-elements-textSecondary">{summary}</p>}
      <div className="mt-3 flex flex-col gap-3">
        {shown.map((section) => (
          <div key={section.heading}>
            <div className="text-xs font-semibold text-devr-elements-textPrimary">{section.heading}</div>
            <ul className="mt-1 flex flex-col gap-0.5 text-[13px] text-devr-elements-textSecondary">
              {section.items.map((item) => (
                <li key={item} className="flex gap-2">
                  <span aria-hidden="true">·</span>
                  <span>{item.replace(/\*\*/g, '')}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {sections.length > 1 && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="mt-3 bg-transparent p-0 text-xs font-medium text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
        >
          {open ? 'Show less' : `Show the full brief (${sections.length - 1} more)`}
        </button>
      )}
      <p className="mt-3 text-[11.5px] text-devr-elements-textTertiary">
        Building this now. Ask for any change at any time.
      </p>
    </section>
  );
});
