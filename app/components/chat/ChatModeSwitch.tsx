import { classNames } from '~/utils/classNames';

type ChatMode = 'discuss' | 'build';

const MODES = [
  {
    mode: 'discuss',
    icon: 'i-ph:list-checks',
    label: 'Plan',
    hint: 'Plan mode: talk it through and get a plan first. No files change until you approve.',
  },
  {
    mode: 'build',
    icon: 'i-ph:lightning',
    label: 'Auto-accept',
    hint: 'Auto-accept edits: Devr builds, edits and runs the project straight away.',
  },
] as const satisfies ReadonlyArray<{ mode: ChatMode; icon: string; label: string; hint: string }>;

interface ChatModeSwitchProps {
  chatMode?: ChatMode;

  /** Labels hide on narrow screens once the chat has started, leaving the icons. */
  compact: boolean;
  onChange: (mode: ChatMode) => void;
}

/** Plan (discuss first) or Auto-accept (build straight away, with the agent loop). */
export function ChatModeSwitch({ chatMode, compact, onChange }: ChatModeSwitchProps) {
  const current: ChatMode = chatMode === 'discuss' ? 'discuss' : 'build';

  return (
    <div
      role="radiogroup"
      aria-label="Chat mode"
      className="flex shrink-0 items-center rounded-full border border-devr-elements-borderColor p-0.5 h-7"
    >
      {MODES.map((option) => {
        const selected = option.mode === current;

        return (
          <button
            key={option.mode}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={option.label}
            title={option.hint}
            onClick={() => onChange(option.mode)}
            className={classNames(
              'flex items-center gap-1 h-full rounded-full px-2 text-xs transition-colors',
              selected
                ? 'bg-accent-500 text-onaccent'
                : 'bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
            )}
          >
            <span className={classNames(option.icon, 'text-[13px]')} />
            <span className={compact ? 'hidden min-[1500px]:inline' : undefined}>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
