import { IconButton } from './IconButton';

/** Question-mark button in the sidebar footer that opens the help pages. */
export function HelpButton(props: { onClick: () => void }) {
  return (
    <IconButton
      icon="i-ph:question"
      size="xl"
      title="Help and documentation"
      className="text-[#666] transition-colors hover:bg-devr-elements-item-backgroundActive/10 hover:text-devr-elements-textPrimary"
      onClick={props.onClick}
    />
  );
}
