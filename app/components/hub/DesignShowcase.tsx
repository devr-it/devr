import type { CSSProperties, ReactNode } from 'react';
import { useDesignFonts } from './DesignPreview';
import { fontStack, type DesignTokens } from '~/lib/team/library';

/*
 * A full-size showcase rendered from a design system's tokens: an app
 * dashboard, a form, a marketing hero and a phone screen. Used by the Design
 * System Studio so every change is seen on real-looking screens at once.
 */

const SHADOW = {
  none: 'none',
  soft: '0 1px 2px rgba(15,15,20,.06), 0 10px 30px rgba(15,15,20,.08)',
  strong: '4px 4px 0 var(--ds-border)',
};

function useVars(tokens: DesignTokens) {
  const { colors } = tokens;
  const space = tokens.density === 'compact' ? 10 : tokens.density === 'spacious' ? 20 : 14;

  return {
    '--ds-primary': colors.primary,
    '--ds-on-primary': colors.primaryText,
    '--ds-accent': colors.accent,
    '--ds-bg': colors.background,
    '--ds-surface': colors.surface,
    '--ds-text': colors.text,
    '--ds-muted': colors.muted,
    '--ds-border': colors.border,
    '--ds-success': colors.success,
    '--ds-warning': colors.warning,
    '--ds-danger': colors.danger,
    '--ds-radius': `${tokens.radius}px`,
    '--ds-radius-sm': `${Math.max(0, tokens.radius - 4)}px`,
    '--ds-radius-lg': `${Math.min(tokens.radius * 1.6, 32)}px`,
    '--ds-space': `${space}px`,
    '--ds-shadow': SHADOW[tokens.shadow],
    '--ds-heading': fontStack(tokens.fonts.heading),
    '--ds-body': fontStack(tokens.fonts.body),
    '--ds-border-w': tokens.shadow === 'strong' ? '2px' : '1px',
  } as CSSProperties;
}

const card: CSSProperties = {
  background: 'var(--ds-surface)',
  border: 'var(--ds-border-w) solid var(--ds-border)',
  borderRadius: 'var(--ds-radius)',
  boxShadow: 'var(--ds-shadow)',
};

const heading = (size: number): CSSProperties => ({
  fontFamily: 'var(--ds-heading)',
  fontWeight: 700,
  fontSize: size,
  letterSpacing: size > 22 ? '-0.03em' : '-0.01em',
  lineHeight: 1.1,
  margin: 0,
});

function Button({ children, kind = 'primary' }: { children: ReactNode; kind?: 'primary' | 'secondary' | 'ghost' }) {
  const style: CSSProperties =
    kind === 'primary'
      ? {
          background: 'var(--ds-primary)',
          color: 'var(--ds-on-primary)',
          border: 'var(--ds-border-w) solid transparent',
        }
      : kind === 'secondary'
        ? {
            background: 'var(--ds-surface)',
            color: 'var(--ds-text)',
            border: 'var(--ds-border-w) solid var(--ds-border)',
          }
        : { background: 'transparent', color: 'var(--ds-accent)', border: 'var(--ds-border-w) solid transparent' };

  return (
    <span
      style={{
        ...style,
        borderRadius: 'var(--ds-radius-sm)',
        padding: '8px 14px',
        fontSize: 13,
        fontWeight: 600,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  );
}

function Badge({ tone, children }: { tone: 'success' | 'warning' | 'danger' | 'accent'; children: ReactNode }) {
  const color = `var(--ds-${tone})`;

  return (
    <span
      style={{
        color,
        background: `color-mix(in srgb, ${color} 14%, transparent)`,
        borderRadius: 999,
        padding: '2px 8px',
        fontSize: 11,
        fontWeight: 600,
      }}
    >
      {children}
    </span>
  );
}

const ROWS = [
  { name: 'Nora Al-Harbi', item: 'Fleet card renewal', amount: '4,200', status: ['Approved', 'success'] },
  { name: 'Omar Khalid', item: 'Fuel top-up · 12 vehicles', amount: '18,750', status: ['Pending', 'warning'] },
  { name: 'Lina Haddad', item: 'Car wash bundle', amount: '960', status: ['Approved', 'success'] },
  { name: 'Yousef Saleh', item: 'Refund request', amount: '1,140', status: ['Rejected', 'danger'] },
] as const;

function Dashboard() {
  const bars = [38, 52, 44, 66, 58, 74, 62, 80, 71, 88, 76, 92];

  return (
    <div style={{ display: 'flex', minHeight: 420 }}>
      <aside
        style={{
          width: 168,
          padding: 'var(--ds-space)',
          borderRight: 'var(--ds-border-w) solid var(--ds-border)',
          background: 'var(--ds-surface)',
        }}
      >
        <div style={{ ...heading(15), display: 'flex', alignItems: 'center', gap: 8, marginBottom: 18 }}>
          <span
            style={{ width: 22, height: 22, borderRadius: 'var(--ds-radius-sm)', background: 'var(--ds-primary)' }}
          />
          Acme
        </div>
        {['Overview', 'Requests', 'Vehicles', 'Reports', 'Settings'].map((item, index) => (
          <div
            key={item}
            style={{
              padding: '7px 10px',
              borderRadius: 'var(--ds-radius-sm)',
              fontSize: 13,
              marginBottom: 2,
              fontWeight: index === 0 ? 600 : 500,
              color: index === 0 ? 'var(--ds-primary)' : 'var(--ds-muted)',
              background: index === 0 ? 'color-mix(in srgb, var(--ds-primary) 10%, transparent)' : 'transparent',
            }}
          >
            {item}
          </div>
        ))}
      </aside>
      <main style={{ flex: 1, padding: 'calc(var(--ds-space) * 1.4)', minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <div>
            <h3 style={heading(22)}>Good morning, Sara</h3>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ds-muted)' }}>
              Here is what changed since yesterday.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button kind="secondary">Export</Button>
            <Button>New request</Button>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 'var(--ds-space)' }}>
          {[
            ['Monthly spend', 'SAR 248,500', '+8.2%', 'success'],
            ['Open requests', '37', '5 urgent', 'warning'],
            ['Flagged refuels', '3', 'Review', 'danger'],
          ].map(([label, value, delta, tone]) => (
            <div key={label} style={{ ...card, padding: 'var(--ds-space)' }}>
              <div style={{ fontSize: 12, color: 'var(--ds-muted)' }}>{label}</div>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 6 }}>
                <span style={heading(22)}>{value}</span>
                <Badge tone={tone as 'success'}>{delta}</Badge>
              </div>
            </div>
          ))}
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1.1fr 1fr',
            gap: 'var(--ds-space)',
            marginTop: 'var(--ds-space)',
          }}
        >
          <div style={{ ...card, padding: 'var(--ds-space)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, fontWeight: 600 }}>
              Spend by month <span style={{ color: 'var(--ds-accent)', fontWeight: 600 }}>2026</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 120, marginTop: 14 }}>
              {bars.map((height, index) => (
                <span
                  key={index}
                  style={{
                    flex: 1,
                    height: `${height}%`,
                    borderRadius: 'var(--ds-radius-sm) var(--ds-radius-sm) 2px 2px',
                    background:
                      index === bars.length - 1
                        ? 'var(--ds-primary)'
                        : 'color-mix(in srgb, var(--ds-primary) 28%, var(--ds-surface))',
                  }}
                />
              ))}
            </div>
          </div>
          <div style={{ ...card, padding: 0, overflow: 'hidden' }}>
            {ROWS.map((row, index) => (
              <div
                key={row.name}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '9px var(--ds-space)',
                  borderTop: index ? 'var(--ds-border-w) solid var(--ds-border)' : 'none',
                  fontSize: 12.5,
                }}
              >
                <span
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 999,
                    background: 'color-mix(in srgb, var(--ds-accent) 18%, var(--ds-surface))',
                    color: 'var(--ds-accent)',
                    display: 'grid',
                    placeItems: 'center',
                    fontSize: 10,
                    fontWeight: 700,
                  }}
                >
                  {row.name
                    .split(' ')
                    .map((part) => part[0])
                    .join('')}
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontWeight: 600 }}>{row.name}</span>
                  <span
                    style={{
                      display: 'block',
                      color: 'var(--ds-muted)',
                      fontSize: 11.5,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {row.item}
                  </span>
                </span>
                <Badge tone={row.status[1]}>{row.status[0]}</Badge>
              </div>
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}

function Field({ label, value, hint, error }: { label: string; value: string; hint?: string; error?: string }) {
  return (
    <label style={{ display: 'block', marginBottom: 'var(--ds-space)' }}>
      <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>{label}</span>
      <span
        style={{
          display: 'block',
          padding: '9px 12px',
          borderRadius: 'var(--ds-radius-sm)',
          border: `var(--ds-border-w) solid ${error ? 'var(--ds-danger)' : 'var(--ds-border)'}`,
          background: 'var(--ds-bg)',
          fontSize: 13,
          color: value ? 'var(--ds-text)' : 'var(--ds-muted)',
        }}
      >
        {value || 'Type here'}
      </span>
      {hint || error ? (
        <span
          style={{
            display: 'block',
            fontSize: 11.5,
            marginTop: 5,
            color: error ? 'var(--ds-danger)' : 'var(--ds-muted)',
          }}
        >
          {error ?? hint}
        </span>
      ) : null}
    </label>
  );
}

function FormScreen() {
  return (
    <div style={{ padding: 'calc(var(--ds-space) * 1.6)', display: 'flex', justifyContent: 'center' }}>
      <div style={{ ...card, padding: 'calc(var(--ds-space) * 1.6)', width: '100%', maxWidth: 440 }}>
        <h3 style={heading(20)}>New purchase request</h3>
        <p style={{ fontSize: 13, color: 'var(--ds-muted)', margin: '6px 0 18px' }}>
          Your manager is notified as soon as you submit.
        </p>
        <Field label="Title" value="Tyres for 4 delivery vans" />
        <Field label="Amount (SAR)" value="12,400" hint="Requests above 10,000 need finance approval." />
        <Field label="Cost centre" value="" error="Choose a cost centre." />
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, margin: '4px 0 18px' }}>
          <span
            style={{
              width: 18,
              height: 18,
              borderRadius: 'calc(var(--ds-radius-sm) / 2)',
              background: 'var(--ds-primary)',
              color: 'var(--ds-on-primary)',
              display: 'grid',
              placeItems: 'center',
              fontSize: 12,
            }}
          >
            ✓
          </span>
          Mark as urgent
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button kind="ghost">Save draft</Button>
          <Button>Submit request</Button>
        </div>
      </div>
    </div>
  );
}

function Hero() {
  return (
    <div style={{ padding: 'calc(var(--ds-space) * 3) calc(var(--ds-space) * 2.4)', textAlign: 'center' }}>
      <Badge tone="accent">New · Spring release</Badge>
      <h2 style={{ ...heading(40), margin: '14px auto 10px', maxWidth: 560 }}>
        Run your whole fleet from <span style={{ color: 'var(--ds-primary)' }}>one place</span>.
      </h2>
      <p style={{ fontSize: 15, color: 'var(--ds-muted)', maxWidth: 460, margin: '0 auto 20px', lineHeight: 1.55 }}>
        Fuel, washing and maintenance, approved in seconds and reconciled automatically.
      </p>
      <div style={{ display: 'flex', justifyContent: 'center', gap: 10 }}>
        <Button>Start free trial</Button>
        <Button kind="secondary">Book a demo</Button>
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0,1fr))',
          gap: 'var(--ds-space)',
          marginTop: 28,
          textAlign: 'left',
        }}
      >
        {[
          ['Instant approvals', 'Managers approve from their phone.'],
          ['Live spend', 'See every litre and riyal as it happens.'],
          ['Fewer surprises', 'Anomalies are flagged before you pay.'],
        ].map(([title, text]) => (
          <div key={title} style={{ ...card, padding: 'var(--ds-space)' }}>
            <span
              style={{
                display: 'block',
                width: 28,
                height: 28,
                borderRadius: 'var(--ds-radius-sm)',
                background: 'color-mix(in srgb, var(--ds-accent) 16%, transparent)',
                marginBottom: 10,
              }}
            />
            <div style={{ fontWeight: 700, fontSize: 14, fontFamily: 'var(--ds-heading)' }}>{title}</div>
            <div style={{ fontSize: 12.5, color: 'var(--ds-muted)', marginTop: 4 }}>{text}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Phone() {
  return (
    <div
      style={{
        width: 250,
        borderRadius: 34,
        padding: 10,
        background: '#111',
        boxShadow: '0 20px 50px rgba(0,0,0,.25)',
      }}
    >
      <div
        style={{
          borderRadius: 26,
          overflow: 'hidden',
          background: 'var(--ds-bg)',
          height: 470,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div style={{ padding: '16px 16px 10px', background: 'var(--ds-primary)', color: 'var(--ds-on-primary)' }}>
          <div style={{ fontSize: 11, opacity: 0.85 }}>Balance</div>
          <div style={{ ...heading(26), color: 'inherit', marginTop: 4 }}>SAR 3,240</div>
          <div style={{ display: 'flex', gap: 6, marginTop: 12 }}>
            {['Top up', 'Pay', 'Cards'].map((label) => (
              <span
                key={label}
                style={{
                  flex: 1,
                  textAlign: 'center',
                  padding: '6px 0',
                  fontSize: 11,
                  fontWeight: 600,
                  borderRadius: 'var(--ds-radius-sm)',
                  background: 'color-mix(in srgb, var(--ds-on-primary) 18%, transparent)',
                }}
              >
                {label}
              </span>
            ))}
          </div>
        </div>
        <div style={{ padding: 12, flex: 1 }}>
          <div style={{ fontSize: 12, fontWeight: 700, margin: '4px 0 8px' }}>Recent</div>
          {ROWS.slice(0, 4).map((row) => (
            <div
              key={row.name}
              style={{ ...card, padding: '8px 10px', marginBottom: 7, display: 'flex', alignItems: 'center', gap: 8 }}
            >
              <span style={{ width: 8, height: 8, borderRadius: 999, background: `var(--ds-${row.status[1]})` }} />
              <span
                style={{
                  flex: 1,
                  fontSize: 11.5,
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {row.item}
              </span>
              <span style={{ fontSize: 11.5, color: 'var(--ds-muted)' }}>{row.amount}</span>
            </div>
          ))}
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-around',
            padding: '10px 0 14px',
            borderTop: 'var(--ds-border-w) solid var(--ds-border)',
            background: 'var(--ds-surface)',
          }}
        >
          {[0, 1, 2, 3].map((index) => (
            <span
              key={index}
              style={{
                width: 22,
                height: 5,
                borderRadius: 999,
                background: index === 0 ? 'var(--ds-primary)' : 'var(--ds-border)',
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 text-[11.5px] font-semibold uppercase tracking-[0.08em] text-devr-elements-textTertiary">
        {title}
      </div>
      <div
        style={{ background: 'var(--ds-bg)', color: 'var(--ds-text)', fontFamily: 'var(--ds-body)' }}
        className="overflow-hidden rounded-[16px] border border-devr-elements-borderColor shadow-[var(--studio-shadow-sm)]"
      >
        {children}
      </div>
    </section>
  );
}

export function DesignShowcase({ tokens }: { tokens: DesignTokens }) {
  useDesignFonts(tokens);

  const vars = useVars(tokens);

  return (
    <div style={vars} className="space-y-6" aria-label="Design system preview">
      <Frame title="App · dashboard">
        <Dashboard />
      </Frame>
      <div className="grid gap-6 xl:grid-cols-[1fr_auto]">
        <Frame title="Form">
          <FormScreen />
        </Frame>
        <section>
          <div className="mb-2 text-[11.5px] font-semibold uppercase tracking-[0.08em] text-devr-elements-textTertiary">
            Mobile
          </div>
          <div
            className="flex justify-center rounded-[16px] border border-dashed border-devr-elements-borderColor p-5"
            style={{ fontFamily: 'var(--ds-body)', color: 'var(--ds-text)' }}
          >
            <Phone />
          </div>
        </section>
      </div>
      <Frame title="Marketing">
        <Hero />
      </Frame>
    </div>
  );
}
