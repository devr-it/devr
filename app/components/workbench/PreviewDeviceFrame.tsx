import type { ReactNode } from 'react';
import { deviceFrameGeometry, frameColor } from './preview-model';
import type { WindowSize } from './preview-window';

/** Whether the Studio is showing its dark theme. */
export function pageIsDark() {
  const root = document.documentElement;

  return (
    root.classList.contains('dark') ||
    root.getAttribute('data-theme') === 'dark' ||
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

/** A drawn phone, tablet or screen around the preview, at the device's real pixel size. */
export function PreviewDeviceFrame({
  size,
  landscape,
  children,
}: {
  size: WindowSize;
  landscape: boolean;
  children: (screen: { width: number; height: number }) => ReactNode;
}) {
  const { frame, screen, notch, homeButton } = deviceFrameGeometry(size, landscape);

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-auto p-0 transition-all duration-300">
      <div
        data-device-frame={size.frameType ?? 'desktop'}
        className="relative shrink-0 overflow-hidden transition-all duration-300"
        style={{
          margin: 40,
          width: frame.width,
          height: frame.height,
          padding: frame.padding,
          borderRadius: frame.radius,
          background: frameColor(pageIsDark()),
          boxShadow: '0 10px 30px rgba(0,0,0,0.2)',
        }}
      >
        <span
          aria-hidden="true"
          className="absolute z-2 rounded-[4px] bg-[#333]"
          style={{
            top: notch.top,
            left: notch.left,
            transform: notch.transform,
            width: notch.width,
            height: notch.height,
          }}
        />
        <span
          aria-hidden="true"
          className="absolute z-2 rounded-full bg-[#333]"
          style={{
            bottom: homeButton.bottom,
            right: homeButton.right,
            transform: homeButton.transform,
            width: homeButton.width,
            height: homeButton.height,
          }}
        />
        {children(screen)}
      </div>
    </div>
  );
}
