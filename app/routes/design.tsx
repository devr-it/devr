import type { MetaFunction } from 'react-router';
import { BrandGlyph, StudioMark } from '~/components/team/StudioMark';
import { inputClass, primaryButtonClass, secondaryButtonClass } from '~/components/team/TeamShell';
import { BRAND } from '~/lib/brand';

export const meta: MetaFunction = () => [{ title: 'Brand & design system · Devr' }];

/*
 * Living reference for the Devr design system. Everything here
 * renders from the real tokens (uno.config.ts + app/styles/variables.scss),
 * so it stays correct when a token changes.
 */

const RAMPS = ['accent', 'gray'] as const;
const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;

const SURFACES = [
  ['Depth 1', 'bg-devr-elements-background-depth-1', 'Page, cards, composer'],
  ['Depth 2', 'bg-devr-elements-background-depth-2', 'Grouped backgrounds, hover'],
  ['Depth 3', 'bg-devr-elements-background-depth-3', 'Pressed, wells'],
] as const;

const TYPE = [
  ['Large title', 'text-[52px] leading-[1.05] font-semibold tracking-[-0.035em]', 'Home hero'],
  ['Title 1', 'text-[32px] font-semibold tracking-[-0.03em]', 'Page titles'],
  ['Title 2', 'text-[26px] font-semibold tracking-[-0.03em]', 'Sign-in card'],
  ['Headline', 'text-[17px] font-semibold tracking-[-0.02em]', 'Section titles'],
  ['Body', 'text-[15px]', 'Inputs, paragraphs'],
  ['Callout', 'text-[13px]', 'Buttons, secondary text'],
  ['Caption', 'text-[12px] text-devr-elements-textTertiary', 'Hints, metadata'],
] as const;

const RADII = [
  ['sm · 8', 'rounded-[8px]'],
  ['md · 12', 'rounded-[12px]'],
  ['lg · 18', 'rounded-[18px]'],
  ['xl · 24', 'rounded-[24px]'],
  ['pill', 'rounded-full'],
] as const;

const SHADOWS = [
  ['sm', 'shadow-[var(--studio-shadow-sm)]'],
  ['md', 'shadow-[var(--studio-shadow-md)]'],
  ['lg', 'shadow-[var(--studio-shadow-lg)]'],
] as const;

export default function DesignSystem() {
  return (
    <main className="min-h-full w-full overflow-y-auto bg-devr-elements-background-depth-2 px-4 py-10">
      <div className="mx-auto max-w-4xl space-y-8">
        <div className="flex items-center justify-between">
          <a href="/" aria-label="Devr home">
            <StudioMark />
          </a>
          <a href="/" className={secondaryButtonClass}>
            Back to projects
          </a>
        </div>
        <header>
          <h1 className="text-[40px] font-semibold tracking-[-0.035em] text-devr-elements-textPrimary">
            Brand & design system
          </h1>
          <p className="mt-1 text-[15px] text-devr-elements-textSecondary max-w-2xl">
            The tokens and components every Devr screen is built from. Calm neutrals, one clay accent, generous space,
            soft depth. Change a token once and every screen follows.
          </p>
        </header>

        <Block
          title="Brand"
          note="Devr: describe an app, and it is built and live. The mark is a lowercase d with a half-lit spark beside it: the idea, a moment before it is built."
        >
          <div className="grid gap-6 md:grid-cols-[1fr_1fr]">
            <div className="flex flex-col justify-between gap-6 rounded-[16px] bg-[#F7F4F1] p-6 dark:bg-[#16171D]">
              <div className="flex items-end gap-4">
                <BrandGlyph className="h-16 w-16" />
                <BrandGlyph className="h-10 w-10" />
                <BrandGlyph className="h-6 w-6" />
                <BrandGlyph className="h-4 w-4" />
              </div>
              <div>
                <p className="text-[44px] font-bold leading-none tracking-[-0.04em] text-[#16171D] dark:text-[#F7F4F1]">
                  devr
                </p>
                <p className="mt-3 text-[17px] font-medium tracking-[-0.01em] text-[#16171D] dark:text-[#F7F4F1]">
                  {BRAND.tagline}
                </p>
              </div>
            </div>
            <div className="space-y-4 text-[13.5px] text-devr-elements-textSecondary">
              <div className="grid grid-cols-3 gap-2">
                {[
                  ['Ink', BRAND.ink, 'Primary actions, text, the mark (paper in dark mode)'],
                  ['Paper', BRAND.paper, 'Surfaces (ink in dark mode)'],
                  ['Paper', '#F7F4F1', 'Warm backgrounds'],
                ].map(([name, hex, use]) => (
                  <div key={name}>
                    <div className="h-14 rounded-[10px] border border-black/5" style={{ background: hex }} />
                    <p className="mt-1.5 font-medium text-devr-elements-textPrimary">{name}</p>
                    <p className="font-mono text-[11.5px]">{hex}</p>
                    <p className="text-[11.5px] text-devr-elements-textTertiary">{use}</p>
                  </div>
                ))}
              </div>
              <ul className="list-disc space-y-1 pl-4">
                <li>The wordmark is always lowercase: devr. In sentences write Devr.</li>
                <li>Clay is for one thing per screen: the main action. Never large clay backgrounds.</li>
                <li>White text on clay passes WCAG AA (4.8:1). In dark mode use clay 400 for text and icons.</li>
                <li>Voice: short, plain and confident. Say what happens, not how clever it is.</li>
              </ul>
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-[12.5px]">
                {[
                  ['Icon SVG', '/logo.svg'],
                  ['Icon 512', '/icon-512.png'],
                  ['Logo light', '/logo-light.png'],
                  ['Logo dark', '/logo-dark.png'],
                  ['Social card', '/social_preview_index.jpg'],
                ].map(([label, href]) => (
                  <a key={href} href={href} download className="font-medium text-accent-600 dark:text-accent-400">
                    {label} ↓
                  </a>
                ))}
              </p>
            </div>
          </div>
        </Block>

        <Block title="Color" note="Brand accent in uno.config.ts (accent ramp). Neutrals follow Apple system grays.">
          {RAMPS.map((ramp) => (
            <div key={ramp} className="mb-4">
              <div className="mb-2 text-[13px] font-medium capitalize text-devr-elements-textSecondary">{ramp}</div>
              <div className="grid grid-cols-11 gap-1.5">
                {STEPS.map((step) => (
                  <div key={step} className="text-center">
                    <div className={`h-12 rounded-[10px] border border-black/5 bg-${ramp}-${step}`} />
                    <div className="mt-1 text-[11px] text-devr-elements-textTertiary">{step}</div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div className="grid grid-cols-3 gap-3">
            {SURFACES.map(([name, cls, use]) => (
              <div key={name} className={`${cls} rounded-[14px] border border-devr-elements-borderColor p-4`}>
                <div className="text-[14px] font-medium text-devr-elements-textPrimary">{name}</div>
                <div className="text-[12px] text-devr-elements-textTertiary">{use}</div>
              </div>
            ))}
          </div>
        </Block>

        <Block title="Typography" note="System font: SF Pro on Apple devices, Inter / Segoe UI elsewhere.">
          <div className="divide-y divide-devr-elements-borderColor">
            {TYPE.map(([name, cls, use]) => (
              <div key={name} className="flex items-baseline justify-between gap-6 py-3">
                <span className={`${cls} text-devr-elements-textPrimary truncate`}>{name}</span>
                <span className="shrink-0 text-[12px] text-devr-elements-textTertiary">{use}</span>
              </div>
            ))}
          </div>
        </Block>

        <Block title="Shape and depth" note="Hairline borders, soft layered shadows, translucent glass for overlays.">
          <div className="grid grid-cols-5 gap-3 mb-5">
            {RADII.map(([name, cls]) => (
              <div key={name} className="text-center">
                <div className={`${cls} h-16 bg-accent-500/10 border border-accent-500/30`} />
                <div className="mt-1 text-[12px] text-devr-elements-textTertiary">{name}</div>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-4 gap-4">
            {SHADOWS.map(([name, cls]) => (
              <div
                key={name}
                className={`${cls} h-20 rounded-[14px] bg-devr-elements-background-depth-1 flex items-center justify-center text-[13px] text-devr-elements-textSecondary`}
              >
                shadow {name}
              </div>
            ))}
            <div className="relative h-20 rounded-[14px] overflow-hidden bg-[linear-gradient(135deg,#111111,#8E8E93)]">
              <div className="studio-glass absolute inset-3 rounded-[10px] flex items-center justify-center text-[13px] text-devr-elements-textPrimary">
                glass
              </div>
            </div>
          </div>
        </Block>

        <Block title="Controls" note="44 px touch targets for primary actions, pills for secondary ones.">
          <div className="flex flex-wrap items-center gap-3 mb-5">
            <button className={primaryButtonClass}>Primary action</button>
            <button className={secondaryButtonClass}>Secondary</button>
            <button className={primaryButtonClass} disabled>
              Disabled
            </button>
            <span className="inline-flex items-center gap-1 rounded-full border border-devr-elements-borderColor px-2.5 h-7 text-xs text-devr-elements-textSecondary">
              <span className="i-ph:sparkle text-sm text-accent-500" /> Model pill
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <input className={inputClass} placeholder="Text field" />
            <input className={inputClass} placeholder="Read only" readOnly />
          </div>
        </Block>

        <Block title="Principles">
          <ul className="grid grid-cols-2 gap-3 text-[14px] text-devr-elements-textSecondary">
            <li>
              <b className="text-devr-elements-textPrimary">Content first.</b> Chrome stays quiet; the app being built
              is the star.
            </li>
            <li>
              <b className="text-devr-elements-textPrimary">One accent.</b> Blue means &ldquo;act here&rdquo;. Nothing
              else is colored.
            </li>
            <li>
              <b className="text-devr-elements-textPrimary">Progressive disclosure.</b> Advanced settings live one click
              away, never on the first screen.
            </li>
            <li>
              <b className="text-devr-elements-textPrimary">Light and dark parity.</b> Every token has both, checked on
              every change.
            </li>
          </ul>
        </Block>
      </div>
    </main>
  );
}

function Block({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="studio-card p-6">
      <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary">{title}</h2>
      {note ? (
        <p className="mt-0.5 mb-4 text-[13px] text-devr-elements-textTertiary">{note}</p>
      ) : (
        <div className="mb-4" />
      )}
      {children}
    </section>
  );
}
