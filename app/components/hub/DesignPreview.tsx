import { useEffect } from 'react';
import { fontStack, googleFontsHref, type DesignTokens } from '~/lib/team/library';

/* Live mini-app rendered from a design system's tokens. */

const loadedFonts = new Set<string>();

export function useDesignFonts(tokens: DesignTokens | null | undefined) {
  const href = tokens ? googleFontsHref(tokens) : null;

  useEffect(() => {
    if (!href || loadedFonts.has(href) || typeof document === 'undefined') {
      return;
    }

    loadedFonts.add(href);

    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }, [href]);
}

const SHADOWS = {
  none: 'none',
  soft: '0 1px 2px rgba(0,0,0,.06), 0 8px 24px rgba(0,0,0,.08)',
  strong: '4px 4px 0 rgba(0,0,0,.9)',
};

export function DesignSwatch({ tokens, size = 14 }: { tokens: DesignTokens | null; size?: number }) {
  if (!tokens) {
    return null;
  }

  const colors = [tokens.colors.primary, tokens.colors.accent, tokens.colors.background, tokens.colors.text];

  return (
    <span className="inline-flex shrink-0 -space-x-1">
      {colors.map((color, index) => (
        <span
          key={index}
          className="rounded-full ring-1 ring-black/10 dark:ring-white/15"
          style={{ width: size, height: size, background: color, zIndex: colors.length - index }}
        />
      ))}
    </span>
  );
}

export function DesignPreview({
  tokens,
  name,
  compact = false,
}: {
  tokens: DesignTokens;
  name?: string;
  compact?: boolean;
}) {
  useDesignFonts(tokens);

  const { colors } = tokens;
  const radius = tokens.radius;

  const shadow =
    tokens.shadow === 'strong' ? SHADOWS.strong.replace('rgba(0,0,0,.9)', colors.border) : SHADOWS[tokens.shadow];

  const pad = tokens.density === 'compact' ? 10 : tokens.density === 'spacious' ? 18 : 14;
  const heading = fontStack(tokens.fonts.heading);
  const body = fontStack(tokens.fonts.body);
  const borderWidth = tokens.shadow === 'strong' && radius === 0 ? 2 : 1;

  return (
    <div
      aria-hidden="true"
      style={{ background: colors.background, color: colors.text, fontFamily: body, padding: pad }}
      className="h-full w-full overflow-hidden select-none"
    >
      <div className="flex items-center justify-between" style={{ marginBottom: pad * 0.8 }}>
        <span style={{ fontFamily: heading, fontWeight: 700, fontSize: compact ? 12 : 14, letterSpacing: '-0.01em' }}>
          {name ?? 'Orders'}
        </span>
        <span className="flex items-center gap-1.5">
          <span style={{ width: 18, height: 18, borderRadius: 999, background: colors.accent, opacity: 0.85 }} />
        </span>
      </div>
      <div
        style={{
          background: colors.surface,
          border: `${borderWidth}px solid ${colors.border}`,
          borderRadius: radius,
          boxShadow: shadow,
          padding: pad,
        }}
      >
        <div className="flex items-baseline justify-between">
          <span style={{ fontFamily: heading, fontWeight: 700, fontSize: compact ? 18 : 24, letterSpacing: '-0.02em' }}>
            SAR 48,250
          </span>
          <span
            style={{
              fontSize: 10,
              fontWeight: 600,
              color: colors.success,
              background: `${colors.success}1f`,
              borderRadius: 999,
              padding: '2px 7px',
            }}
          >
            +12.4%
          </span>
        </div>
        <div style={{ fontSize: 11, color: colors.muted, marginTop: 2 }}>Revenue this month</div>
        {!compact ? (
          <div
            style={{
              marginTop: pad,
              height: 30,
              border: `${borderWidth}px solid ${colors.border}`,
              borderRadius: Math.max(0, radius - 2),
              background: colors.background,
              fontSize: 11,
              color: colors.muted,
              display: 'flex',
              alignItems: 'center',
              padding: '0 10px',
            }}
          >
            Search orders…
          </div>
        ) : null}
        <div className="flex items-center gap-2" style={{ marginTop: pad }}>
          <span
            style={{
              background: colors.primary,
              color: colors.primaryText,
              borderRadius: radius >= 16 ? 999 : Math.max(0, radius - 2),
              padding: compact ? '5px 10px' : '7px 14px',
              fontSize: 11,
              fontWeight: 600,
              border: tokens.shadow === 'strong' ? `${borderWidth}px solid ${colors.border}` : undefined,
              boxShadow: tokens.shadow === 'strong' ? `2px 2px 0 ${colors.border}` : undefined,
            }}
          >
            New order
          </span>
          <span style={{ fontSize: 11, color: colors.accent, fontWeight: 600 }}>View all</span>
          <span className="ml-auto flex gap-1">
            <span style={{ width: 7, height: 7, borderRadius: 999, background: colors.warning }} />
            <span style={{ width: 7, height: 7, borderRadius: 999, background: colors.danger }} />
          </span>
        </div>
      </div>
    </div>
  );
}
