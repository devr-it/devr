import { useId, type ReactNode } from 'react';
import { FieldError, focusRing, inputClass } from '~/components/settings/ui';
import { describeDestination, githubDestination, type FieldErrors, type GithubCodeConfig } from '~/lib/team/hosting';
import { classNames } from '~/utils/classNames';

/*
 * Where an app's code goes on GitHub: an organization or your own account,
 * one repository per app or one shared repository with a folder per app, and
 * the branch. Shows an example of the result as you type.
 */

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const id = useId();

  return (
    <div>
      <div id={id} className="mb-1.5 text-[13px] font-medium text-devr-elements-textPrimary">
        {label}
      </div>
      <div
        role="radiogroup"
        aria-labelledby={id}
        className="inline-flex flex-wrap gap-1 rounded-[12px] bg-devr-elements-background-depth-3 p-1"
      >
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={value === option.id}
            onClick={() => onChange(option.id)}
            className={classNames(
              'h-8 rounded-[9px] px-3 text-[12.5px] transition-colors',
              focusRing,
              value === option.id
                ? 'bg-devr-elements-background-depth-1 font-medium text-devr-elements-textPrimary shadow-sm'
                : 'bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function TextField({
  label,
  hint,
  value,
  placeholder,
  error,
  onChange,
}: {
  label: string;
  hint?: ReactNode;
  value: string;
  placeholder?: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium text-devr-elements-textPrimary">
        {label}
      </label>
      <input
        id={id}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
        className={inputClass}
      />
      {hint && !error ? (
        <p id={`${id}-hint`} className="mt-1 text-[12px] text-devr-elements-textTertiary">
          {hint}
        </p>
      ) : null}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

export function GithubCodeForm({
  value,
  errors,
  onChange,
}: {
  value: GithubCodeConfig;
  errors: FieldErrors;
  onChange: (value: GithubCodeConfig) => void;
}) {
  const set = <K extends keyof GithubCodeConfig>(key: K, next: GithubCodeConfig[K]) =>
    onChange({ ...value, [key]: next });

  const example = describeDestination(githubDestination(value, 'expense-tracker'));

  return (
    <div className="space-y-4 rounded-[12px] border border-devr-elements-borderColor p-4">
      <Choice
        label="Whose GitHub"
        value={value.ownerKind}
        options={[
          { id: 'org', label: 'An organization' },
          { id: 'user', label: 'The token’s own account' },
        ]}
        onChange={(next) => set('ownerKind', next)}
      />
      <TextField
        label={value.ownerKind === 'org' ? 'Organization name' : 'Account name (optional)'}
        hint={
          value.ownerKind === 'org'
            ? 'As in github.com/<name>.'
            : 'Leave empty to use the account the token belongs to.'
        }
        value={value.owner}
        placeholder={value.ownerKind === 'org' ? 'acme-apps' : 'your-name'}
        error={errors.owner}
        onChange={(next) => set('owner', next)}
      />
      <Choice
        label="How to organize"
        value={value.layout}
        options={[
          { id: 'repo-per-app', label: 'A repository for each app' },
          { id: 'one-repo', label: 'One repository, a folder per app' },
        ]}
        onChange={(next) => set('layout', next)}
      />
      {value.layout === 'repo-per-app' ? (
        <TextField
          label="Repository name"
          hint="{app} becomes the app’s short name. Devr creates each repository as private."
          value={value.repoPattern}
          placeholder="{app}"
          error={errors.repoPattern}
          onChange={(next) => set('repoPattern', next)}
        />
      ) : (
        <>
          <TextField
            label="Repository"
            hint="It must already exist, with at least one file."
            value={value.repo}
            placeholder="apps"
            error={errors.repo}
            onChange={(next) => set('repo', next)}
          />
          <TextField
            label="Folder for each app"
            hint="{app} becomes the app’s short name. Only this folder is changed when the app is published."
            value={value.folderPattern}
            placeholder="apps/{app}"
            error={errors.folderPattern}
            onChange={(next) => set('folderPattern', next)}
          />
        </>
      )}
      <TextField
        label="Branch"
        hint="Created from the repository’s main branch if it doesn’t exist yet."
        value={value.branch}
        placeholder="main"
        error={errors.branch}
        onChange={(next) => set('branch', next)}
      />
      <p className="rounded-[10px] bg-devr-elements-background-depth-2 px-3 py-2 text-[12.5px] text-devr-elements-textSecondary">
        Example: an app called “Expense tracker” goes to{' '}
        <span className="font-mono text-devr-elements-textPrimary">{example}</span> on{' '}
        <span className="font-mono text-devr-elements-textPrimary">{value.branch || 'main'}</span>.
      </p>
    </div>
  );
}
