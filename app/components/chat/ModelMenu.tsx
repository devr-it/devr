import * as Menu from '@radix-ui/react-dropdown-menu';
import { useModelChoices } from '~/lib/hooks/useModelChoices';
import { useTeamDefaults } from '~/lib/hooks/useTeamDefaults';
import type { ModelInfo } from '~/lib/models/types';
import {
  AUTO_FAST_MODEL,
  AUTO_MODEL,
  AUTO_QUALITY_MODEL,
  PROVIDER_FRIENDLY,
  autoModeOf,
  friendlyModelName,
  isRoutedProvider,
  type AutoMode,
} from '~/lib/team/model-catalog';
import type { ProviderInfo } from '~/types/model';
import { classNames } from '~/utils/classNames';

/*
 * The model picker on the prompt box. Three plain choices first (Auto, Best
 * quality, Fast), then a short list of named models grouped by service, only
 * from services this workspace has a key for. The choice is saved per person
 * (cookie), like before.
 */

type Props = {
  /** The current choice (a model id, or one of the Auto ids) and its service. */
  model?: string;
  provider?: Pick<ProviderInfo, 'name'>;

  /** Models of the current provider, used only for services Auto doesn't cover (Google, local…). */
  modelList: readonly ModelInfo[];

  /** `provider` is the service the model belongs to; Auto choices pass the best available one. */
  onPick: (model: string, provider?: string) => void;

  /** Opens the full provider and API key settings (hidden in team mode). */
  onMoreSettings?: () => void;
};

const TRIGGER_LOOK = [
  'flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-devr-elements-borderColor bg-transparent px-2.5 text-xs',
  'text-devr-elements-textSecondary transition-colors hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary',
  'data-[state=open]:bg-devr-elements-background-depth-2 data-[state=open]:text-devr-elements-textPrimary',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60',
].join(' ');

/** The tile behind each Auto choice's icon; Auto itself is the accented one. */
const modeTile = (mode: AutoMode) =>
  `flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] ${
    mode === 'auto'
      ? 'bg-accent-500 text-onaccent'
      : 'bg-devr-elements-background-depth-3 text-devr-elements-textPrimary'
  }`;

const MODES: { id: string; mode: AutoMode; label: string; hint: string; icon: string }[] = [
  {
    id: AUTO_MODEL,
    mode: 'auto',
    label: 'Auto',
    hint: 'Picks the right model for each step. Recommended.',
    icon: 'i-ph:sparkle',
  },
  {
    id: AUTO_QUALITY_MODEL,
    mode: 'quality',
    label: 'Best quality',
    hint: 'The strongest model, thinking hardest. Slower.',
    icon: 'i-ph:medal',
  },
  {
    id: AUTO_FAST_MODEL,
    mode: 'fast',
    label: 'Fast',
    hint: 'Quick replies for small changes and questions.',
    icon: 'i-ph:lightning',
  },
];

function triggerLabel(model: string | undefined, current: ModelInfo | undefined) {
  const mode = MODES.find((item) => item.id === model);

  if (mode) {
    return mode.label;
  }

  if (!model) {
    return 'Choose model';
  }

  return friendlyModelName(model, current?.label);
}

export function ModelMenu({ model, provider, modelList, onPick, onMoreSettings }: Props) {
  const choices = useModelChoices();
  const mode = autoModeOf(model);

  // Devr Cloud: AI is included, so there is never a key of one's own to add.
  const aiIncluded = useTeamDefaults()?.platformKeysOnly === true;

  const routedProvider = provider && choices.providers.includes(provider.name) ? provider.name : choices.providers[0];

  // Services Auto doesn't route (Google, Mistral, local models…) keep their plain list.
  const otherModels =
    provider && !isRoutedProvider(provider.name)
      ? modelList.filter((item) => item.provider === provider.name && !autoModeOf(item.name)).slice(0, 10)
      : [];

  const current = modelList.find((item) => item.name === model);
  const canRoute = choices.providers.length > 0;
  const triggerIcon = MODES.find((item) => item.id === model)?.icon ?? 'i-ph:cpu';

  const itemClass = classNames(
    'flex cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13px] outline-none',
    'text-devr-elements-textPrimary data-[highlighted]:bg-devr-elements-background-depth-3',
  );
  const labelClass =
    'px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-devr-elements-textTertiary';

  const separatorClass = 'my-1.5 h-px bg-devr-elements-borderColor';

  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <button
          type="button"
          aria-label={`Model: ${triggerLabel(model, current)}. Change model`}
          title={mode ? MODES.find((item) => item.mode === mode)?.hint : `Always uses ${triggerLabel(model, current)}`}
          className={TRIGGER_LOOK}
        >
          <span className={classNames(triggerIcon, 'text-[13px]')} aria-hidden="true" />
          <span>{triggerLabel(model, current)}</span>
          <span className="i-ph:caret-down text-[10px] opacity-70" aria-hidden="true" />
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="z-[1000] w-[300px] rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-1.5 shadow-[var(--studio-shadow-lg)] outline-none focus-visible:shadow-[var(--studio-shadow-lg)]"
        >
          {canRoute || !choices.loaded ? (
            <Menu.RadioGroup value={model ?? ''} aria-label="How Devr picks a model">
              {MODES.map((item) => (
                <Menu.RadioItem
                  key={item.id}
                  value={item.id}
                  className={itemClass}
                  disabled={!canRoute}
                  onSelect={() => onPick(item.id, routedProvider)}
                >
                  <span className={modeTile(item.mode)} aria-hidden="true">
                    <span className={classNames(item.icon, 'text-[15px]')} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{item.label}</span>
                    <span className="block text-[11.5px] leading-snug text-devr-elements-textSecondary">
                      {item.hint}
                    </span>
                  </span>
                  <Menu.ItemIndicator>
                    <span className="i-ph:check text-sm" aria-hidden="true" />
                  </Menu.ItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          ) : null}

          {choices.groups.length > 0 && (
            <>
              <Menu.Separator className={separatorClass} />
              <div className="max-h-[260px] overflow-y-auto">
                <Menu.RadioGroup value={model ?? ''} aria-label="Always use one model">
                  {choices.groups.map((group) => (
                    <Menu.Group key={group.provider}>
                      <Menu.Label className={labelClass}>
                        {group.label}
                        {choices.groups.length > 1 ? (
                          <span className="ml-1.5 normal-case tracking-normal text-devr-elements-textTertiary/80">
                            · {PROVIDER_FRIENDLY[group.provider].blurb}
                          </span>
                        ) : null}
                      </Menu.Label>
                      {group.models.map((item) => (
                        <Menu.RadioItem
                          key={`${item.provider}:${item.model}`}
                          value={item.model}
                          className={itemClass}
                          onSelect={() => onPick(item.model, item.provider)}
                        >
                          <span className="i-ph:cpu text-[15px] text-devr-elements-textSecondary" aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block">{item.label}</span>
                            {item.hint ? (
                              <span className="block text-[11.5px] leading-snug text-devr-elements-textSecondary">
                                {item.hint}
                              </span>
                            ) : null}
                          </span>
                          <Menu.ItemIndicator>
                            <span className="i-ph:check text-sm" aria-hidden="true" />
                          </Menu.ItemIndicator>
                        </Menu.RadioItem>
                      ))}
                    </Menu.Group>
                  ))}
                </Menu.RadioGroup>
              </div>
            </>
          )}

          {otherModels.length > 0 && (
            <>
              <Menu.Separator className={separatorClass} />
              <Menu.Label className={labelClass}>{provider?.name}</Menu.Label>
              <Menu.RadioGroup value={model ?? ''} aria-label={`${provider?.name} models`}>
                {otherModels.map((item) => (
                  <Menu.RadioItem
                    key={item.name}
                    value={item.name}
                    className={itemClass}
                    onSelect={() => onPick(item.name, item.provider)}
                  >
                    <span className="i-ph:cpu text-[15px] text-devr-elements-textSecondary" aria-hidden="true" />
                    <span className="flex-1">{friendlyModelName(item.name, item.label)}</span>
                    <Menu.ItemIndicator>
                      <span className="i-ph:check text-sm" aria-hidden="true" />
                    </Menu.ItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </>
          )}

          {choices.loaded && !canRoute && otherModels.length === 0 && (
            <p className="px-2.5 py-2 text-[12.5px] leading-snug text-devr-elements-textSecondary">
              {aiIncluded
                ? 'AI is not available right now. Try again in a moment.'
                : 'No AI service is connected yet. Add an OpenRouter key (one key, every major model) in Settings, under Models.'}
            </p>
          )}

          {onMoreSettings && (
            <>
              <Menu.Separator className={separatorClass} />
              <Menu.Item className={itemClass} onSelect={onMoreSettings}>
                <span
                  className="i-ph:sliders-horizontal text-[15px] text-devr-elements-textSecondary"
                  aria-hidden="true"
                />
                <span className="flex-1">Services and keys…</span>
              </Menu.Item>
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
