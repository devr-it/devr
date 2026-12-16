import { memo } from 'react';
import { BriefCard } from './BriefCard';
import { Markdown } from './Markdown';
import { userBubbleModel, type AttachmentChip } from './user-bubble';
import type { AnyPart } from '~/lib/persistence/messageMigration';

/** `content` is the legacy text field; `parts` the v5+ message parts. */
type UserMessageProps = { content?: unknown; parts: AnyPart[] | undefined };

const bubbleLook =
  'studio-user-bubble ml-auto flex max-w-[85%] flex-col rounded-[20px] rounded-br-[6px] bg-devr-elements-background-depth-2 px-4 py-2.5 text-devr-elements-textPrimary';

function Thumbnails({ urls }: { urls: string[] }) {
  // The row stays mounted (hidden) when empty so the bubble layout never jumps.
  return (
    <div className={urls.length ? 'mb-3 flex gap-3.5' : 'hidden'}>
      {urls.map((url, i) => (
        <div key={i} className="relative flex overflow-hidden rounded-lg border border-devr-elements-borderColor">
          <span className="block h-16 w-16 bg-transparent outline-none">
            <img src={url} alt={`Image ${i + 1}`} className="h-full w-full rounded-lg" style={{ objectFit: 'fill' }} />
          </span>
        </div>
      ))}
    </div>
  );
}

function Chips({ chips }: { chips: AttachmentChip[] }) {
  if (!chips.length) {
    return null;
  }

  return (
    <div className="mb-2 flex flex-wrap gap-1.5">
      {chips.map((chip, i) => (
        <span
          key={chip.name + '#' + i}
          className="inline-flex max-w-[260px] items-center gap-1.5 rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-2 py-1 text-[12.5px]"
        >
          <span className={chip.icon + ' shrink-0 text-[15px] text-devr-elements-textSecondary'} />
          <span className="truncate">{chip.name}</span>
          <span className="shrink-0 text-[11px] text-devr-elements-textTertiary">{chip.detail}</span>
        </span>
      ))}
    </div>
  );
}

/** A message the person sent: text, pictures, attachment chips and, when present, the build brief. */
export const UserMessage = memo((props: UserMessageProps) => {
  const model = userBubbleModel(props.content, props.parts);

  const bubble = (
    <div className={bubbleLook}>
      <Thumbnails urls={model.imageUrls} />
      <Chips chips={model.chips} />
      <Markdown html>{model.text}</Markdown>
    </div>
  );

  if (!model.brief) {
    return bubble;
  }

  return (
    <div className="flex flex-col gap-3">
      {bubble}
      <BriefCard markdown={model.brief.body} />
    </div>
  );
});
