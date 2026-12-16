import type { HTMLAttributes, ReactNode } from 'react';
import {
  StickToBottom as BaseStickToBottom,
  useStickToBottomContext,
  type StickToBottomContext,
  type StickToBottomProps,
} from 'use-stick-to-bottom';

export * from 'use-stick-to-bottom';

interface ContentProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children: ((context: StickToBottomContext) => ReactNode) | ReactNode;
}

/*
 * The package's Content fills its parent (height: 100%). Before a chat starts, the home page stacks the composer and
 * the starter ideas under it, so the scroll area must only be as tall as its messages; otherwise the empty area pushes
 * the composer down over the ideas.
 */
function Content({ children, ...props }: ContentProps) {
  const context = useStickToBottomContext();

  return (
    <div ref={context.scrollRef} className="w-full h-auto">
      <div {...props} ref={context.contentRef}>
        {typeof children === 'function' ? children(context) : children}
      </div>
    </div>
  );
}

export function StickToBottom(props: StickToBottomProps) {
  return <BaseStickToBottom {...props} />;
}

StickToBottom.Content = Content;
