import * as Menu from '@radix-ui/react-dropdown-menu';
import { type ToolAccessMode, useToolAccessStore } from '~/lib/stores/integrations/toolAccess';
import { classNames } from '~/utils/classNames';

interface AccessChoice {
  value: ToolAccessMode;
  title: string;
  hint: string;
  icon: string;
}

/* The two ways the assistant may use tools: pause for a yes each time, or go ahead. */
const CHOICES: readonly AccessChoice[] = [
  { value: 'ask-for-all', title: 'Ask For All', hint: 'Ask before running each tool', icon: 'i-ph:hand' },
  {
    value: 'full-access',
    title: 'Full Access',
    hint: 'Run tools without asking each time',
    icon: 'i-ph:shield-warning',
  },
];

const choiceFor = (mode: ToolAccessMode) => CHOICES.find((choice) => choice.value === mode) ?? CHOICES[0];

/** Composer button that switches how freely tools run. */
export function ToolAccessMenu() {
  const mode = useToolAccessStore((store) => store.mode);
  const setMode = useToolAccessStore((store) => store.setMode);
  const current = choiceFor(mode);
  const unrestricted = mode === 'full-access';

  const triggerTone = unrestricted
    ? 'hover:text-accent-500 text-accent-500'
    : 'hover:text-devr-elements-textPrimary text-devr-elements-textPrimary';

  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <button
          type="button"
          aria-label={`Tool access: ${current.title}`}
          title="Choose tool access mode"
          className={classNames(
            'inline-flex items-center gap-1 px-2 py-1 text-xs rounded-md transition-colors',
            'border border-devr-elements-borderColor bg-devr-elements-background-depth-3',
            'focus-visible:ring-2 focus-visible:ring-devr-elements-focus focus-visible:outline-none',
            triggerTone,
          )}
        >
          <div className={current.icon} />
          <span>{current.title}</span>
          <div className="i-ph:caret-down" aria-hidden />
        </button>
      </Menu.Trigger>

      <Menu.Portal>
        <Menu.Content
          sideOffset={6}
          align="start"
          className="z-[1000] p-1 min-w-[245px] rounded-lg shadow-lg bg-devr-elements-background-depth-2 border border-devr-elements-borderColor"
        >
          {CHOICES.map((choice) => {
            const active = choice.value === mode;

            const tone = active
              ? choice.value === 'full-access' && 'text-accent-500'
              : 'text-devr-elements-textPrimary';

            return (
              <Menu.Item
                key={choice.value}
                className={classNames(
                  'flex items-start gap-2 px-3 py-2 rounded-md cursor-pointer transition-colors outline-none',
                  'data-[highlighted]:bg-devr-elements-background-depth-3 hover:bg-devr-elements-background-depth-3',
                  tone,
                )}
                onSelect={() => setMode(choice.value)}
              >
                <div className={classNames('text-base mt-0.5', choice.icon)} />
                <span className="flex flex-1 flex-col min-w-0">
                  <span className="font-medium text-sm">{choice.title}</span>
                  <span className="text-devr-elements-textSecondary text-xs">{choice.hint}</span>
                </span>
                {active ? <div className="mt-1 text-sm i-ph:check" /> : null}
              </Menu.Item>
            );
          })}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
