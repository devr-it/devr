import { ServiceLogo } from '~/components/ui/ServiceLogo';
import { providerInfo, SLOTS, type Stack } from '~/lib/team/hosting';
import { classNames } from '~/utils/classNames';

/** The logos of the services an app's stack uses, in slot order, each once. */
export function StackLogos({ stack, className }: { stack: Stack; className?: string }) {
  const seen = new Set<string>();

  const parts = SLOTS.map((slot) => ({ slot, id: stack[slot] as string })).filter(({ id }) => {
    if (id === 'none' || id === 'devr' || seen.has(id)) {
      return false;
    }

    seen.add(id);

    return true;
  });

  if (parts.length === 0) {
    return null;
  }

  return (
    <span className={classNames('inline-flex shrink-0 items-center -space-x-1', className)}>
      {parts.map(({ slot, id }) => (
        <span key={`${slot}-${id}`} title={providerInfo(slot, id).label}>
          <ServiceLogo id={id} name={providerInfo(slot, id).label} size="sm" />
        </span>
      ))}
    </span>
  );
}
