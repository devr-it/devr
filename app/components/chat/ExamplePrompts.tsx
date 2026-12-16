import { STARTER_IDEAS, type StarterIdea } from '~/lib/team/onboarding';

/**
 * Starter ideas on the empty home screen. Picking one fills the prompt box
 * (it does not send), so people can read and adjust the description first.
 */
export function ExamplePrompts({ onPick }: { onPick?: (idea: StarterIdea) => void }) {
  return (
    <section
      id="examples"
      data-tour="ideas"
      aria-labelledby="starter-ideas"
      className="relative mx-auto w-full max-w-[44rem] px-4"
    >
      <div className="mb-3 flex items-baseline justify-between gap-3 px-0.5">
        <h2 id="starter-ideas" className="text-[13px] font-medium text-devr-elements-textSecondary">
          Start from an idea
        </h2>
        <span className="hidden text-[12px] text-devr-elements-textTertiary sm:inline">
          Picks fill the box. Edit before you send.
        </span>
      </div>
      <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {STARTER_IDEAS.map((idea, index) => (
          <li key={idea.id} className="sy-enter" style={{ ['--sy-i' as string]: index + 2 }}>
            <button
              type="button"
              disabled={!onPick}
              onClick={() => onPick?.(idea)}
              className="group flex h-full w-full items-start gap-3 rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-3.5 text-left shadow-[var(--studio-shadow-sm)] transition-[box-shadow,transform,border-color] duration-200 hover:-translate-y-px hover:border-devr-elements-borderColorActive hover:shadow-[var(--studio-shadow-md)] active:translate-y-0 active:scale-[0.99] disabled:opacity-60"
            >
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 text-devr-elements-textPrimary transition-colors group-hover:bg-accent-500 group-hover:text-onaccent">
                <span aria-hidden="true" className={`${idea.icon} text-[18px]`} />
              </span>
              <span className="min-w-0">
                <span className="block text-[14px] font-medium tracking-[-0.01em] text-devr-elements-textPrimary">
                  {idea.title}
                </span>
                <span className="mt-0.5 block text-[12.5px] leading-snug text-devr-elements-textTertiary">
                  {idea.summary}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
