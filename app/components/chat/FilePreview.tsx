interface FilePreviewProps {
  files: File[];
  imageDataList: string[];
  onRemove: (index: number) => void;
}

const STRIP =
  'mx-2 -mt-1 p-2 flex flex-row overflow-x-auto rounded-lg rounded-b-none border border-b-none border-devr-elements-borderColor bg-devr-elements-background-depth-3';

const REMOVE =
  'absolute -right-1 -top-1 z-10 w-5 h-5 flex items-center justify-center rounded-full bg-black shadow-md transition-colors hover:bg-gray-900';

const CAPTION =
  'absolute bottom-0 w-full h-5 px-2 flex items-center rounded-b-lg text-xs font-thin text-devr-elements-textTertiary bg-devr-elements-background-depth-2';

/** Thumbnails of the pictures attached to the message being written, each removable. */
export default function FilePreview({ files, imageDataList, onRemove }: FilePreviewProps) {
  if (!files?.length) {
    return null;
  }

  return (
    <div className={STRIP}>
      {files.map((file, position) => {
        const picture = imageDataList[position];

        return (
          <div key={`${file.name}${file.size}`} className="relative mr-2">
            {picture ? (
              <div className="relative">
                <img alt={file.name} src={picture} className="rounded-lg max-h-20" />
                <button className={REMOVE} onClick={() => onRemove(position)}>
                  <div className="w-3 h-3 text-gray-200 i-ph:x" />
                </button>
                <div className={CAPTION}>
                  <span className="truncate">{file.name}</span>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
