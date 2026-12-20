import type { ReactNode } from 'react';
import { StudioMark } from './StudioMark';

/*
 * Plain server-rendered layout for the team pages (login, invite, team admin).
 * These pages use regular HTML forms, so they work before any client JS loads.
 */

export function AuthCard({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <main className="min-h-full w-full flex items-center justify-center bg-devr-elements-background-depth-2 bg-[radial-gradient(900px_420px_at_50%_0%,rgba(128,128,128,0.08),transparent_70%)] px-4 py-12">
      <div className="w-full max-w-[400px]">
        <div className="flex flex-col items-center mb-7">
          <StudioMark size="lg" showName={false} />
          <h1 className="mt-5 text-[26px] font-semibold tracking-[-0.03em] text-devr-elements-textPrimary">{title}</h1>
          {subtitle ? (
            <p className="mt-1.5 text-[14px] text-center text-devr-elements-textSecondary">{subtitle}</p>
          ) : null}
        </div>
        <div className="studio-glass rounded-[20px] p-6 shadow-[var(--studio-shadow-lg)]">{children}</div>
        <p className="mt-6 text-center text-[12px] text-devr-elements-textTertiary">Devr</p>
      </div>
    </main>
  );
}

export function Field({
  label,
  name,
  type = 'text',
  autoComplete,
  defaultValue,
  readOnly,
  required = true,
  minLength,
}: {
  label: string;
  name: string;
  type?: string;
  autoComplete?: string;
  defaultValue?: string;
  readOnly?: boolean;
  required?: boolean;
  minLength?: number;
}) {
  return (
    <label className="block mb-4">
      <span className="block text-[13px] font-medium text-devr-elements-textSecondary mb-1.5">{label}</span>
      <input
        name={name}
        type={type}
        autoComplete={autoComplete}
        defaultValue={defaultValue}
        readOnly={readOnly}
        required={required}
        minLength={minLength}
        className={inputClass + (readOnly ? ' opacity-70' : '')}
      />
    </label>
  );
}

export const inputClass =
  'w-full h-11 rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3.5 text-[15px] text-devr-elements-textPrimary placeholder:text-devr-elements-textTertiary outline-none transition-shadow duration-200 focus:border-accent-500 focus:shadow-[var(--studio-focus-ring)]';

export const primaryButtonClass =
  'inline-flex items-center justify-center h-11 rounded-[12px] bg-accent-500 px-5 text-[15px] font-medium text-onaccent shadow-[0_1px_2px_rgba(0,0,0,0.12)] hover:bg-accent-600 active:scale-[0.99] transition-all duration-200 disabled:opacity-60';

export const secondaryButtonClass =
  'inline-flex items-center justify-center h-9 rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3.5 text-[13px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 transition-colors duration-200 disabled:opacity-60';

export function FormError({ message }: { message?: string | null }) {
  if (!message) {
    return null;
  }

  return (
    <p
      role="alert"
      className="mb-4 rounded-[12px] bg-red-500/10 px-3.5 py-2.5 text-[13px] text-red-600 dark:text-red-400"
    >
      {message}
    </p>
  );
}

export function FormNotice({ message }: { message?: string | null }) {
  if (!message) {
    return null;
  }

  return (
    <p
      role="status"
      className="mb-4 rounded-[12px] bg-green-500/10 px-3.5 py-2.5 text-[13px] text-green-700 dark:text-green-400"
    >
      {message}
    </p>
  );
}

/** Only same-site relative paths are allowed as post-login destinations. */
export function safeNext(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return '/';
  }

  return value;
}
