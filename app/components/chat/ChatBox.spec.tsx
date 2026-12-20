import * as rtl from '@testing-library/react';
import * as fc from 'fast-check';
import type { ComponentProps as PropsOf } from 'react';
import { vi, describe, expect, it } from 'vitest';
import * as composer from './ChatBox';

const renderNothing = vi.hoisted(() => () => null);

vi.mock('remix-utils/client-only', () => ({ ClientOnly: renderNothing }));
vi.mock('~/components/chat/AttachmentMenu', () => ({ AttachmentMenu: renderNothing }));
vi.mock('~/components/chat/TerminalContextAttachments', () => ({ TerminalContextAttachments: renderNothing }));
vi.mock('~/components/chat/ToolAccessMenu', () => ({ ToolAccessMenu: renderNothing }));
vi.mock('~/lib/stores/workspace/workbench', () => ({ workbenchStore: Object.create(null) }));

type BoxProps = PropsOf<typeof composer.ChatBox>;

const idle = () => undefined;

/** Smallest prop set the composer renders with; each test overrides what it watches. */
function propsWith(extra: Partial<BoxProps> = {}): BoxProps {
  const flags = { chatStarted: true, isStreaming: false, isListening: false, qrModalOpen: false };
  const model = { isModelSettingsCollapsed: true, setIsModelSettingsCollapsed: idle, provider: undefined };
  const lists = { providerList: [], modelList: [], apiKeys: {}, isModelLoading: undefined, onApiKeysChange: idle };
  const draft = { input: 'A habit tracker', handleInputChange: idle, handlePaste: idle, textareaRef: undefined };
  const sizes = { TEXTAREA_MIN_HEIGHT: 44, TEXTAREA_MAX_HEIGHT: 240, uploadedFiles: [], imageDataList: [] };
  const handlers = { handleSendMessage: idle, startListening: idle, stopListening: idle, handleFileUpload: idle };

  return { ...flags, ...model, ...lists, ...draft, ...sizes, ...handlers, setQrModalOpen: idle, ...extra };
}

const mount = (extra?: Partial<BoxProps>) => rtl.render(<composer.ChatBox {...propsWith(extra)} />);
const textareaIn = (root: HTMLElement) => root.querySelector('textarea') as HTMLTextAreaElement;

describe('composer keys and typing', () => {
  it('Enter sends, or stops when busy; Shift+Enter, IME composition and other keys do nothing', () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    const view = mount({ handleSendMessage: onSend, handleStop: onStop });

    fc.assert(
      fc.property(
        fc.record({
          key: fc.constantFrom('Enter', 'Tab', 'x'),
          shiftKey: fc.boolean(),
          isComposing: fc.boolean(),
          streaming: fc.boolean(),
          improving: fc.boolean(),
        }),
        ({ key, shiftKey, isComposing, streaming, improving }) => {
          onSend.mockReset();
          onStop.mockReset();
          view.rerender(
            <composer.ChatBox
              {...propsWith({
                handleSendMessage: onSend,
                handleStop: onStop,
                isStreaming: streaming,
                enhancingPrompt: improving,
              })}
            />,
          );

          const box = textareaIn(view.container);
          const press = rtl.createEvent.keyDown(box, { key, shiftKey, isComposing, cancelable: true });
          rtl.fireEvent(box, press);

          const submits = key === 'Enter' && !shiftKey && !isComposing;
          const working = streaming || improving;

          expect(press.defaultPrevented).toBe(submits);
          expect(onSend.mock.calls.length).toBe(submits && !working ? 1 : 0);
          expect(onStop.mock.calls.length).toBe(submits && working ? 1 : 0);
        },
      ),
      { examples: [[{ key: 'Enter', shiftKey: false, isComposing: true, streaming: false, improving: false }]] },
    );
  });

  it('hands each keystroke change to the owner', () => {
    const onTyped = vi.fn();
    const view = mount({ input: '', handleInputChange: onTyped });

    rtl.fireEvent.change(textareaIn(view.container), { target: { value: 'hi there' } });

    expect(onTyped).toHaveBeenCalledTimes(1);
  });

  it('locks the textarea when no input handler is given (server-rendered fallback)', () => {
    const view = mount({ handleInputChange: undefined });

    expect(textareaIn(view.container).disabled).toBe(true);
  });
});

describe('composer modes', () => {
  it('Plan turns the agent loop off and Auto-accept turns it back on', () => {
    const onMode = vi.fn();
    const onAgent = vi.fn();
    mount({ chatMode: 'build', setChatMode: onMode, setAgentMode: onAgent });

    const radio = (name: string) => rtl.screen.getByRole('radio', { name });
    expect(radio('Auto-accept').getAttribute('aria-checked')).toBe('true');

    rtl.fireEvent.click(radio('Plan'));
    expect(onMode).toHaveBeenLastCalledWith('discuss');
    expect(onAgent).toHaveBeenLastCalledWith(false);

    rtl.fireEvent.click(radio('Auto-accept'));
    expect(onMode).toHaveBeenLastCalledWith('build');
    expect(onAgent).toHaveBeenLastCalledWith(true);
  });

  it('describes planning in the placeholder while in plan mode', () => {
    const view = mount({ chatMode: 'discuss' });

    expect(textareaIn(view.container).placeholder).toMatch(/plan it with you/);
  });
});

describe('composer notices', () => {
  it('shows Undo after an improved prompt, and a progress label instead while improving', () => {
    const onUndo = vi.fn();
    const view = mount({ promptEnhanced: true, undoEnhancement: onUndo });

    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledTimes(1);

    view.rerender(
      <composer.ChatBox {...propsWith({ promptEnhanced: true, enhancingPrompt: true, undoEnhancement: onUndo })} />,
    );
    expect(rtl.screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(rtl.screen.queryByText('Improving…')).not.toBeNull();
  });

  it('shows the picked element tag and clears it on request', () => {
    const onPick = vi.fn();

    const picked = {
      tagName: 'BUTTON',
      displayText: 'button.cta',
      id: 'cta',
      className: 'cta',
      textContent: 'Buy now',
      styles: {},
      rect: { x: 4, y: 4, width: 80, height: 24, top: 4, left: 4 },
    };
    mount({ selectedElement: picked, setSelectedElement: onPick });

    expect(rtl.screen.queryByText('BUTTON')).not.toBeNull();
    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: 'Clear' }));
    expect(onPick).toHaveBeenCalledWith(null);
  });

  it('offers Improve only once the draft has non-blank text', () => {
    const view = mount({ input: '\t  ' });
    expect(rtl.screen.queryByRole('button', { name: /Improve/ })).toBeNull();

    view.rerender(<composer.ChatBox {...propsWith({ input: 'a bakery site' })} />);
    expect(rtl.screen.queryByRole('button', { name: /Improve/ })).not.toBeNull();
  });
});
