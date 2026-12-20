import { useStore } from '@nanostores/react';
import { buildBriefStore, setBuildBrief } from '~/lib/stores/conversation/build-brief';
import { STACKS } from '~/lib/team/build-brief';
import { classNames } from '~/utils/classNames';

/** Start-screen choice of stack, sent with every build request. Every build is a complete, working app. */
export function BuildBriefPicker() {
  const brief = useStore(buildBriefStore);
  const selected = STACKS.find((stack) => stack.id === brief.stack) ?? STACKS[0];

  return (
    <div className="mx-auto w-full max-w-[44rem] px-4 animate-fade-in animation-delay-200">
      <div className="flex flex-wrap items-center justify-center gap-1.5" role="radiogroup" aria-label="Stack">
        {STACKS.map((stack) => {
          const active = stack.id === brief.stack;

          return (
            <button
              key={stack.id}
              type="button"
              role="radio"
              aria-checked={active}
              title={stack.hint}
              onClick={() => setBuildBrief({ stack: stack.id })}
              className={classNames(
                'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-medium transition-all',
                active
                  ? 'border-accent-500 bg-accent-500 text-onaccent shadow-[var(--studio-shadow-sm)]'
                  : 'border-devr-elements-borderColor bg-devr-elements-background-depth-1 text-devr-elements-textSecondary hover:border-accent-300 hover:text-devr-elements-textPrimary',
              )}
            >
              <span className={classNames(stack.icon, 'text-[14px]')} />
              {stack.label}
              {!stack.runsInBrowser ? (
                <span
                  className={classNames(
                    'rounded-full px-1.5 text-[9.5px] font-semibold uppercase tracking-wide',
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-devr-elements-background-depth-3 text-devr-elements-textTertiary',
                  )}
                >
                  Beta
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-center text-[12px] text-devr-elements-textTertiary">{selected.hint}</p>
    </div>
  );
}
