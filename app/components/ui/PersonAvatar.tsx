import { useEffect, useState } from 'react';
import { initialsFor } from '~/lib/team/account';
import { classNames } from '~/utils/classNames';

interface PersonAvatarProps {
  name: string;

  /** The person's own photo; without one their initials are shown in a neutral circle. */
  photoUrl?: string | null;
  className?: string;
}

export function PersonAvatar({ name, photoUrl, className }: PersonAvatarProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => setFailed(false), [photoUrl]);

  const base = classNames(
    'inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full',
    'bg-devr-elements-background-depth-3 text-devr-elements-textSecondary',
    'ring-1 ring-inset ring-black/5 dark:ring-white/10',
    'font-semibold',
    className,
  );

  if (photoUrl && !failed) {
    return (
      <span className={base}>
        <img src={photoUrl} alt="" className="h-full w-full object-cover" onError={() => setFailed(true)} />
      </span>
    );
  }

  return (
    <span aria-hidden="true" className={base}>
      {initialsFor(name)}
    </span>
  );
}
