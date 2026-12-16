import type { CSSProperties } from 'react';

type OverlayOptions = {
  /** Headline under the spinner. */
  message?: string;

  /** 0–100; when given, a bar is drawn under the message. */
  progress?: number;

  /** Small caption below the bar. */
  progressText?: string;
};

const clampPercent = (value: number) => (value < 0 ? 0 : value > 100 ? 100 : value);

/** Full-screen blocking veil shown while a long import or clone runs. */
export function LoadingOverlay({ message = 'Loading...', progress, progressText }: OverlayOptions) {
  const hasBar = typeof progress === 'number';
  const fill: CSSProperties | undefined = hasBar ? { width: `${clampPercent(progress)}%` } : undefined;
  const caption = 'text-devr-elements-textTertiary';

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/80 backdrop-blur-sm">
      <section className="relative flex flex-col items-center gap-4 rounded-lg p-8 shadow-lg bg-devr-elements-background-depth-2">
        <span aria-hidden className="i-svg-spinners:90-ring-with-bg text-[2rem] text-devr-elements-loader-progress" />
        <p className={`text-lg ${caption}`}>{message}</p>
        {hasBar ? (
          <div className="flex w-64 flex-col gap-2">
            <div className="h-2 w-full overflow-hidden rounded-full bg-devr-elements-background-depth-1">
              <div
                className="h-full rounded-full bg-devr-elements-loader-progress transition-all duration-300 ease-out"
                style={fill}
              />
            </div>
            {progressText ? <p className={`text-center text-sm ${caption}`}>{progressText}</p> : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
