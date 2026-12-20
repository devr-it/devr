const STRIP =
  'mx-2 -mt-1 p-2 flex flex-row gap-2 overflow-x-auto rounded-t-lg border border-b-0 border-devr-elements-borderColor bg-devr-elements-background-depth-3';

const REMOVE =
  'absolute -right-1 -top-1 z-10 w-5 h-5 flex items-center justify-center rounded-full bg-black text-gray-200 shadow-md transition-colors hover:bg-gray-900';

const CAPTION =
  'absolute bottom-0 w-full h-5 px-2 truncate rounded-b-lg text-xs leading-5 text-devr-elements-textTertiary bg-devr-elements-background-depth-2';

type AttachedPicturesProps = {
  files: readonly File[];

  /** Data URLs, one per file and in the same order; a picture still being read has none yet. */
  previews: readonly string[];
  onRemove: (position: number) => void;
};

/** Thumbnails of the pictures going out with the message being written. */
export function AttachedPictures({ files, previews, onRemove }: AttachedPicturesProps) {
  if (files.length === 0) {
    return null;
  }

  return (
    <ul className={STRIP}>
      {files.map(({ name, size }, position) =>
        previews[position] ? (
          <li key={`${position}:${name}:${size}`} className="relative shrink-0 list-none">
            <img alt={name} src={previews[position]} className="rounded-lg max-h-20" />
            <button type="button" aria-label={`Remove ${name}`} className={REMOVE} onClick={() => onRemove(position)}>
              <span aria-hidden className="w-3 h-3 i-ph:x" />
            </button>
            <span className={CAPTION}>{name}</span>
          </li>
        ) : null,
      )}
    </ul>
  );
}
