import * as Sheet from '@radix-ui/react-dialog';
import { X } from 'lucide-react';

/*
 * Help: Devr's own short guide, shown in the app. Written for people who
 * are not engineers: what to type, what happens, and where things live.
 */

type HelpSheetProps = { open: boolean; onClose: () => void };

const SECTIONS: { icon: string; title: string; points: string[] }[] = [
  {
    icon: 'i-ph:chat-circle-text',
    title: 'Ask for an app',
    points: [
      'Describe what you want in your own words. One line is enough, for example "a roadmap for my team".',
      'Devr writes a short brief of what it will build, shows it, and starts building straight away.',
      'Attach a PRD, notes or a screenshot if you have one; Devr builds from it.',
    ],
  },
  {
    icon: 'i-ph:arrows-clockwise',
    title: 'Change it',
    points: [
      'Keep talking: "make the header blue", "add due dates", "only managers can delete".',
      'Click the pointer in the preview to pick something on screen and change it directly.',
      'Every build is a checkpoint. "Roll back here" takes the app back to that moment.',
    ],
  },
  {
    icon: 'i-ph:list-checks',
    title: 'Plan first (optional)',
    points: [
      'Switch to Plan to talk an idea through before anything is built.',
      'When the plan looks right, click "Build it" or just say so in any words.',
    ],
  },
  {
    icon: 'i-ph:shield-check',
    title: 'Errors fix themselves',
    points: [
      'After each build Devr opens the app, clicks through it and fixes what it finds, without asking.',
      'If it cannot fix something after three tries, it tells you what is wrong.',
    ],
  },
  {
    title: 'Publish and share',
    icon: 'i-ph:rocket-launch',
    points: [
      'Publish gives the app its own address. Your data is saved in the app’s own database.',
      'People on your team can sign in with their Devr account. Use Share to build together.',
      'Apps shows everything you have published: users, data, files and earlier versions.',
    ],
  },
  {
    icon: 'i-ph:graph',
    title: 'Hub',
    points: [
      'Skills teach Devr how your team works. Import your own, or add a skill pack from GitHub.',
      'Design systems keep every app on-brand. Pick one with Design, or type @ in the chat.',
      'Connectors are the services the AI can use while it builds, such as GitHub.',
    ],
  },
];

/** The in-app help sheet, sliding in from the right. */
export function DocumentationPanel({ open, onClose }: HelpSheetProps) {
  const closeWhenHidden = (visible: boolean) => {
    if (!visible) {
      onClose();
    }
  };

  return (
    <Sheet.Root open={open} onOpenChange={closeWhenHidden}>
      <Sheet.Portal>
        <Sheet.Overlay className="fixed inset-0 z-[1000] bg-black/40 backdrop-blur-md transition-opacity data-[state=open]:fade-in-0 data-[state=open]:animate-in" />
        <Sheet.Content className="fixed inset-y-0 right-0 z-[1001] flex w-full flex-col border-l border-devr-elements-borderColor bg-devr-elements-background-depth-1 text-devr-elements-textPrimary shadow-2xl outline-none sm:inset-y-3 sm:right-3 sm:w-[min(640px,75vw)] sm:rounded-xl sm:border">
          <header className="h-16 px-5 sm:px-7 gap-4 flex shrink-0 items-center justify-between border-b border-devr-elements-borderColor">
            <div className="gap-3 flex items-center min-w-0">
              <div className="w-10 h-10 rounded-xl flex shrink-0 items-center justify-center text-devr-elements-item-contentAccent bg-devr-elements-background-depth-3">
                <div className="w-5 h-5 i-ph:book-open-text" />
              </div>
              <div className="overflow-hidden">
                <Sheet.Title className="truncate text-sm font-semibold">How Devr works</Sheet.Title>
                <Sheet.Description className="truncate text-xs text-devr-elements-textSecondary">
                  Describe it. Devr builds it.
                </Sheet.Description>
              </div>
            </div>
            <Sheet.Close asChild>
              <button
                type="button"
                aria-label="Close help"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-devr-elements-textSecondary transition-colors hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
              >
                <X className="w-5 h-5" />
              </button>
            </Sheet.Close>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-7">
            <div className="flex flex-col gap-6">
              {SECTIONS.map((section) => (
                <section key={section.title} className="flex gap-3">
                  <div
                    className={`${section.icon} mt-0.5 h-5 w-5 shrink-0 text-devr-elements-textSecondary`}
                    aria-hidden="true"
                  />
                  <div className="overflow-hidden">
                    <h3 className="text-sm font-semibold">{section.title}</h3>
                    <ul className="mt-1.5 flex flex-col gap-1 text-[13px] leading-5 text-devr-elements-textSecondary">
                      {section.points.map((point) => (
                        <li key={point}>{point}</li>
                      ))}
                    </ul>
                  </div>
                </section>
              ))}
            </div>
          </div>
        </Sheet.Content>
      </Sheet.Portal>
    </Sheet.Root>
  );
}
