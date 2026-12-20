import { Anchor, Arrow, Content, Portal, Root, Trigger } from '@radix-ui/react-popover';
import type { ReactNode } from 'react';

type Placement = {
  side: 'top' | 'right' | 'bottom' | 'left' | undefined;
  align: 'center' | 'start' | 'end' | undefined;
};

/** Click-to-open bubble anchored to `trigger`, used for small inline details. */
export default function InlinePopover(props: Placement & { trigger: ReactNode; children?: ReactNode }) {
  return (
    <Root>
      <Trigger asChild>{props.trigger}</Trigger>
      <Anchor />
      <Portal>
        <Content
          side={props.side}
          align={props.align}
          sideOffset={10}
          className="z-workbench rounded-md p-2 shadow-xl bg-devr-elements-background-depth-2 text-devr-elements-item-contentAccent"
        >
          {props.children}
          <Arrow className="bg-devr-elements-item-background-depth-2" />
        </Content>
      </Portal>
    </Root>
  );
}
