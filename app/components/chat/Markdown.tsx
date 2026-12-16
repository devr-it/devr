/*
 * `UIMessage` is imported under another name on purpose: a bare `Message`
 * type here would quietly resolve to the DOM's Message interface.
 */
import type { UIMessage as AiMessage } from 'ai';
import React, { memo, useMemo, useRef, type PropsWithChildren, type ReactNode } from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import type { BundledLanguage } from 'shiki';
import { Artifact, openArtifactInWorkbench } from './Artifact';
import { CodeBlock } from './CodeBlock';
import styles from './Markdown.module.scss';
import ThoughtBox from './ThoughtBox';
import {
  codeLanguage,
  isExternalLink,
  isQuickAction,
  parseSelectedElement,
  quickActionIcon,
  quickActionText,
  readQuickAction,
  safeLinkTarget,
  splitStreamBlocks,
  type QuickAction,
} from './markdown-logic';
import type { ReplyWiring } from './reply-props';
import { createMessage } from '~/lib/persistence/messageMigration';
import { classNames } from '~/utils/classNames';
import { createScopedLogger } from '~/utils/logger';
import { rehypePlugins, remarkPlugins, stripCodeFenceFromArtifact } from '~/utils/markdown';

const logger = createScopedLogger('Markdown');

/** The reply wiring quick-action buttons need (they never answer tool calls). */
type ActionWiring = Omit<ReplyWiring, 'addToolResult'>;

/*
 * Rendering switches, all off by default:
 * - html: let raw HTML through (sanitised against the allowlist in ~/utils/markdown);
 * - limitedMarkdown: only paragraphs, code and emphasis, the rest shows as source text;
 * - isStreaming: the text is still arriving, so finished blocks render once and are
 *   left alone, only the last block re-renders per token, and code skips highlighting.
 */
type RenderSwitches = Partial<Record<'html' | 'limitedMarkdown' | 'isStreaming', boolean>>;

type MarkdownProps = ActionWiring & RenderSwitches & { children: string };

type Plugins = ReturnType<typeof remarkPlugins>;
type HastElement = NonNullable<ExtraProps['node']>;

type RenderContext = {
  chatMode?: ActionWiring['chatMode'];
  streaming: boolean;

  /** Without a way to send, buttons that would send something are left out. */
  canSend: boolean;

  /** Always the newest callbacks, read when a button is clicked. */
  actions: { current: Omit<ActionWiring, 'chatMode'> };
};

/* ------------------------------------------------------- custom elements */

function SelectedElementCard({ raw }: { raw: unknown }) {
  const element = parseSelectedElement(raw);

  return (
    <div className="my-2 rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-3 p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="text-xs font-mono bg-devr-elements-background-depth-2 px-2 py-1 rounded text-devr-elements-textTertiary">
          {element?.tagName}
        </span>
        {element?.className ? (
          <span className="text-xs text-devr-elements-textSecondary">.{element.className}</span>
        ) : null}
      </div>
      <code className="block rounded border border-devr-elements-borderColor !bg-devr-elements-background-depth-2 p-2 text-sm !text-devr-elements-textSecondary">
        {element?.displayText}
      </code>
    </div>
  );
}

function BuildPrompt({ children }: PropsWithChildren) {
  const focusChatInput = () => {
    document.querySelector<HTMLTextAreaElement>('textarea[data-chat-input], textarea')?.focus();
  };

  return (
    <div className="mt-4 rounded-xl border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4 shadow-sm">
      <div className="flex items-center gap-2 text-sm font-semibold text-devr-elements-textPrimary">
        <span className="i-ph:check-circle text-lg" aria-hidden="true" />
        Ready to build this?
      </div>
      <p className="text-xs text-devr-elements-textSecondary mt-1">
        Devr builds it now and shows it in the preview. You can keep changing it afterwards.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2 [&_button]:text-sm">{children}</div>
      <button
        type="button"
        className="mt-3 bg-transparent p-0 text-xs text-devr-elements-textSecondary underline-offset-2 hover:underline hover:text-devr-elements-textPrimary"
        onClick={focusChatInput}
      >
        Or tell me what to change in the plan
      </button>
    </div>
  );
}

/** What each kind of quick action does when clicked. */
const QUICK_ACTION_HANDLERS: Partial<
  Record<string, (action: QuickAction, wiring: RenderContext['actions']['current']) => void>
> = {
  file: (action) => openArtifactInWorkbench(action.path),
  message: (action, wiring) => sendQuickMessage('quick-action-message', action, wiring),

  // Building needs both a way to send and a way to switch modes.
  implement: (action, wiring) => {
    if (!wiring.append || !wiring.setChatMode) {
      return;
    }

    wiring.setChatMode('build');
    sendQuickMessage('quick-action-implement', action, wiring);
  },
  link: (action) => {
    const target = safeLinkTarget(action.href, window.location.origin);

    if (!target) {
      logger.warn('Refused to open quick-action link', action.href);
      return;
    }

    window.open(target, '_blank', 'noopener,noreferrer');
  },
};

function sendQuickMessage(idPrefix: string, action: QuickAction, wiring: RenderContext['actions']['current']) {
  const text = quickActionText(wiring.model, wiring.provider?.name, action.message);
  const message = createMessage({ id: `${idPrefix}-${Date.now()}`, role: 'user', text });
  wiring.append?.(message as unknown as AiMessage);
}

/** Quick actions that send a message, so they need `append`. */
const SENDING_ACTIONS: ReadonlySet<string> = new Set(['message', 'implement']);

function runQuickAction(action: QuickAction, context: RenderContext) {
  const handler = action.kind ? QUICK_ACTION_HANDLERS[action.kind] : undefined;
  handler?.(action, context.actions.current);
}

type QuickActionButtonProps = PropsWithChildren<{ properties: Record<string, unknown>; context: RenderContext }>;

function QuickActionButton({ properties, children, context }: QuickActionButtonProps) {
  const action = readQuickAction(properties);

  if (!context.canSend && action.kind && SENDING_ACTIONS.has(action.kind)) {
    return null;
  }

  const prominent = action.kind === 'implement' && context.chatMode === 'discuss';

  return (
    <button
      type="button"
      className={
        prominent
          ? 'inline-flex h-9 items-center justify-center gap-2 rounded-full bg-accent-500 px-4 font-medium text-onaccent shadow-[0_1px_2px_rgba(0,0,0,0.12)] hover:bg-accent-600 transition-colors cursor-pointer'
          : 'flex items-center justify-center gap-2 rounded-md px-3 py-1.5 text-xs bg-devr-elements-item-backgroundAccent text-devr-elements-item-contentAccent opacity-90 hover:opacity-100 cursor-pointer'
      }
      data-type={action.kind ?? undefined}
      data-message={action.message || undefined}
      data-path={action.path || undefined}
      data-href={action.href || undefined}
      onClick={() => runQuickAction(action, context)}
    >
      <span className={classNames('text-lg', quickActionIcon(action.kind))} aria-hidden="true" />
      {children}
    </button>
  );
}

function hasBuildAction(node: HastElement | undefined): boolean {
  return Boolean(
    node?.children.some(
      (child) => child.type === 'element' && readQuickAction(child.properties ?? {}).kind === 'implement',
    ),
  );
}

/* -------------------------------------------------------------- renderers */

function ArtifactMarker({ properties }: { properties: Record<string, unknown> }) {
  const ids = {
    messageId: String(properties.dataMessageId ?? ''),
    artifactId: String(properties.dataArtifactId ?? ''),
  };

  if (!ids.messageId || !ids.artifactId) {
    logger.error('Artifact marker without ids', ids);
  }

  return <Artifact {...ids} />;
}

/*
 * The message parser leaves marker <div>s behind (artifacts, a picked page
 * element, a thought); each one is swapped for its own component.
 */
const MARKER_RENDERERS: Array<
  [marker: string, render: (properties: Record<string, unknown>, inner: ReactNode) => ReactNode]
> = [
  ['__devrArtifact__', (properties) => <ArtifactMarker properties={properties} />],
  ['__devrSelectedElement__', (properties) => <SelectedElementCard raw={properties.dataElement} />],
  ['__devrThought__', (_properties, inner) => <ThoughtBox title="Thought process">{inner}</ThoughtBox>],
];

function buildComponents(context: RenderContext): Components {
  return {
    div({ node, className, children, ...rest }) {
      const properties = (node?.properties ?? {}) as Record<string, unknown>;
      const marker = MARKER_RENDERERS.find(([name]) => (className ?? '').includes(name));

      if (marker) {
        return marker[1](properties, children);
      }

      if (isQuickAction(properties)) {
        // A plan in discuss mode ends with a build card instead of a plain button row.
        const offerBuild =
          context.canSend && context.chatMode === 'discuss' && !context.streaming && hasBuildAction(node);

        return offerBuild ? (
          <BuildPrompt>{children}</BuildPrompt>
        ) : (
          <div className="mt-3.5 flex flex-wrap items-center gap-2">{children}</div>
        );
      }

      return (
        <div className={className} {...rest}>
          {children}
        </div>
      );
    },

    button({ node, children, ...rest }) {
      const properties = (node?.properties ?? {}) as Record<string, unknown>;

      if (isQuickAction(properties)) {
        return (
          <QuickActionButton properties={properties} context={context}>
            {children}
          </QuickActionButton>
        );
      }

      return <button {...rest}>{children}</button>;
    },

    pre({ node, children, ...rest }) {
      const code = node?.children[0];
      const text = code?.type === 'element' && code.tagName === 'code' ? code.children[0] : undefined;

      // An empty fence has no text node; render it as a plain <pre>.
      const fenced = code?.type === 'element' && text?.type === 'text';

      if (!fenced) {
        return React.createElement('pre', rest, children);
      }

      const { className, ...codeProperties } = code.properties ?? {};

      return (
        <CodeBlock
          {...codeProperties}
          code={text.value ?? ''}
          language={codeLanguage(className) as BundledLanguage}
          isStreaming={context.streaming}
        />
      );
    },

    a({ node: _node, href, children, ...rest }) {
      if (!isExternalLink(href)) {
        return (
          <a href={href} {...rest}>
            {children}
          </a>
        );
      }

      return (
        <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
          {children}
        </a>
      );
    },
  };
}

/* ------------------------------------------------------------- rendering */

type BlockProps = { source: string; components: Components; remark: Plugins; rehype: Plugins };

function MarkdownBlock({ source, components, remark, rehype }: BlockProps) {
  return (
    <ReactMarkdown components={components} remarkPlugins={remark} rehypePlugins={rehype}>
      {source}
    </ReactMarkdown>
  );
}

/** A finished block: renders again only if its text, renderers or plugins change. */
const SettledBlock = memo(
  MarkdownBlock,
  (before, after) =>
    before.source === after.source &&
    before.components === after.components &&
    before.remark === after.remark &&
    before.rehype === after.rehype,
);

function MarkdownView(props: MarkdownProps) {
  const { children, chatMode, append, setChatMode, model, provider } = props;
  const streaming = props.isStreaming === true;
  const limited = props.limitedMarkdown === true;
  const allowHtml = props.html === true;

  const actions = useRef({ append, setChatMode, model, provider });
  actions.current = { append, setChatMode, model, provider };

  const canSend = append !== undefined;

  const components = useMemo(
    () => buildComponents({ chatMode, streaming, canSend, actions }),
    [chatMode, streaming, canSend],
  );

  const remark = useMemo(() => remarkPlugins(limited), [limited]);
  const rehype = useMemo(() => rehypePlugins(allowHtml), [allowHtml]);

  const source = stripCodeFenceFromArtifact(children);
  const blocks = streaming ? splitStreamBlocks(source) : { settled: [], live: source };
  const shared = { components, remark, rehype };

  return (
    <div className={styles.body}>
      {blocks.settled.map((block, index) => (
        <SettledBlock key={index} source={block} {...shared} />
      ))}
      <MarkdownBlock source={blocks.live} {...shared} />
    </div>
  );
}

export const Markdown = memo(MarkdownView);
