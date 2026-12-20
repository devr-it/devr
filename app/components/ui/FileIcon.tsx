import { fileIconKind } from './file-icon-kind';
import { classNames } from '~/utils/classNames';

const SIZES = { sm: 'w-4 h-4', md: 'w-5 h-5', lg: 'w-6 h-6' } as const;

type FileIconProps = { filename: string; className?: string; size?: keyof typeof SIZES };

/** A coloured icon for a file, chosen from its name. */
export function FileIcon({ filename, className, size = 'md' }: FileIconProps) {
  const { icon, color } = fileIconKind(filename);

  return <span aria-hidden="true" className={classNames(icon, color, SIZES[size], className)} />;
}
