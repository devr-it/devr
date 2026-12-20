import type { LibraryItem } from '~/lib/team/library';
import { FEATURED_PACKS } from '~/lib/team/skill-pack';

/*
 * Featured skill packs: open skill repositories on GitHub, one click to read
 * and pick from. Their text is never shipped with Devr; Add downloads it.
 */

/** How many of the person's skills came from this pack (imported skills say "From github.com/<source>"). */
function addedFrom(items: LibraryItem[] | null, source: string) {
  const marker = `github.com/${source}`.toLowerCase();
  return (items ?? []).filter((item) => item.kind === 'skill' && item.description.toLowerCase().includes(marker))
    .length;
}

export function FeaturedPacks({
  items,
  onAdd,
  disabled,
}: {
  items: LibraryItem[] | null;
  onAdd: (source: string) => void;
  disabled?: boolean;
}) {
  return (
    <section aria-labelledby="featured-packs" className="mt-6">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="featured-packs" className="text-[14px] font-semibold text-devr-elements-textPrimary">
          Featured skill packs
        </h2>
        <span className="text-[12px] text-devr-elements-textTertiary">
          Open source, downloaded from GitHub when you add one
        </span>
      </div>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {FEATURED_PACKS.map((pack) => {
          const added = addedFrom(items, pack.source);

          return (
            <li
              key={pack.source}
              className="flex flex-col rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4"
            >
              <div className="flex items-center gap-2">
                <span className="i-ph:github-logo text-[16px] text-devr-elements-textSecondary" aria-hidden="true" />
                <h3 className="truncate text-[14px] font-semibold text-devr-elements-textPrimary">{pack.name}</h3>
              </div>
              <p className="mt-1 line-clamp-3 flex-1 text-[12.5px] leading-snug text-devr-elements-textSecondary">
                {pack.description}
              </p>
              <p className="mt-2 truncate font-mono text-[11px] text-devr-elements-textTertiary">
                {pack.source} · {pack.license}
              </p>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onAdd(pack.source)}
                  aria-label={`Add ${pack.name}`}
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-accent-500 px-3 text-[12.5px] font-medium text-onaccent hover:bg-accent-600 disabled:opacity-50"
                >
                  <span className="i-ph:plus" aria-hidden="true" /> {added ? 'Add again' : 'Add'}
                </button>
                {added ? (
                  <span className="text-[11.5px] text-devr-elements-textTertiary">
                    {added} skill{added === 1 ? '' : 's'} added
                  </span>
                ) : (
                  <a
                    href={`https://github.com/${pack.source}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[12px] text-devr-elements-textSecondary hover:underline"
                  >
                    View on GitHub
                  </a>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
