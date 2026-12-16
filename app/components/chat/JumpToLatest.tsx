import { useStickToBottomContext } from '~/lib/hooks';

/** A fade and a "Go to last message" button, shown while the transcript is scrolled up. */
export function JumpToLatest() {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();

  if (isAtBottom) {
    return null;
  }

  return (
    <>
      <div className="sticky bottom-0 left-0 right-0 bg-gradient-to-t from-devr-elements-background-depth-1 to-transparent h-20 z-10" />
      <button
        type="button"
        className="sticky z-50 bottom-2 mx-auto flex h-8 items-center justify-center gap-1.5 rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 text-xs font-medium text-devr-elements-textPrimary shadow-sm"
        onClick={() => scrollToBottom()}
      >
        Go to last message
        <span className="i-ph:arrow-down animate-bounce" />
      </button>
    </>
  );
}
