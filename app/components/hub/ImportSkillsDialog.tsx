import JSZip from 'jszip';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { teamHubBackend, type HubBackend } from './hub-backend';
import { primaryButtonClass, secondaryButtonClass } from '~/components/team/TeamShell';
import { parseSkillMarkdown, skillsFromFiles, type ImportedSkill, type MarkdownFile } from '~/lib/team/skill-import';
import { classNames as cx } from '~/utils/classNames';

/*
 * Bring your own skills: SKILL.md or .md files, a ZIP of skill folders, a
 * skill pack from GitHub (a public repository or one of its folders), or
 * pasted markdown. Everything is shown first; nothing is saved until Import.
 */

export type ImportSource = 'files' | 'github' | 'paste';

const BATCH = 100;

async function readFiles(list: FileList): Promise<MarkdownFile[]> {
  const files: MarkdownFile[] = [];

  for (const file of Array.from(list)) {
    if (/\.zip$/i.test(file.name)) {
      const archive = await JSZip.loadAsync(file);

      const entries = Object.values(archive.files).filter(
        (entry) => !entry.dir && /\.(md|markdown)$/i.test(entry.name),
      );

      for (const entry of entries.slice(0, 2000)) {
        files.push({ path: entry.name, text: await entry.async('string') });
      }
    } else if (/\.(md|markdown|txt)$/i.test(file.name)) {
      // Folder uploads carry their relative path, which keeps SKILL.md folders together.
      const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      files.push({ path: path.replace(/\.txt$/i, '.md'), text: await file.text() });
    }
  }

  return files;
}

/** Reads a public GitHub repository's skills on the server (nothing is saved). */
export async function previewSkillPack(source: string) {
  const response = await fetch('/api/hub/skill-pack', {
    method: 'POST',
    body: JSON.stringify({ source }),
    headers: { 'content-type': 'application/json' },
  });

  const data = (await response.json().catch(() => null)) as {
    skills?: ImportedSkill[];
    label?: string;
    license?: string | null;
    error?: string;
  } | null;

  if (!response.ok || !data?.skills) {
    throw new Error(data?.error ?? 'Could not read that repository.');
  }

  return { skills: data.skills, label: data.label ?? source, license: data.license ?? null };
}

export function ImportSkillsDialog({
  onClose,
  onImported,
  pack,
  startOn = 'files',
  backend = teamHubBackend,
}: {
  onImported: (message: string) => void;
  onClose(): void;

  /** Where the skills are saved: the team library, or this browser in solo mode (no "who can use them"). */
  backend?: HubBackend;

  /** Opens straight on the GitHub tab and reads this pack ("owner/repo"). */
  pack?: string;

  /** Which way of importing is open first. */
  startOn?: ImportSource;
}) {
  const [source, setSource] = useState<ImportSource>(pack ? 'github' : startOn);
  const [skills, setSkills] = useState<ImportedSkill[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [github, setGithub] = useState(pack ?? '');
  const [packInfo, setPackInfo] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  const [visibility, setVisibility] = useState<'team' | 'private'>('team');
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const show = (found: ImportedSkill[], empty: string) => {
    if (found.length === 0) {
      setProblem(empty);
      return;
    }

    setSkills(found);
    setPicked(new Set(found.map((_, index) => index)));
  };

  const fromFiles = async (list: FileList | null) => {
    if (!list?.length) {
      return;
    }

    setProblem(null);
    setBusy('Reading files…');

    try {
      show(
        skillsFromFiles(await readFiles(list)),
        'No skills found. Use SKILL.md or other .md files, or a ZIP of them.',
      );
    } catch {
      setProblem('Those files could not be read.');
    } finally {
      setBusy(null);
    }
  };

  const fromGithub = async (link = github) => {
    setProblem(null);
    setBusy('Downloading the skill pack from GitHub…');

    try {
      const found = await previewSkillPack(link);
      setPackInfo(`${found.label}${found.license ? ` · ${found.license}` : ''}`);
      show(found.skills, 'No skills found in that repository.');
    } catch (cause) {
      setProblem((cause as Error).message);
    } finally {
      setBusy(null);
    }
  };

  // A featured pack's Add opens the dialog already reading it.
  useEffect(() => {
    if (pack) {
      void fromGithub(pack);
    }
  }, [pack]);

  const fromPaste = () => {
    setProblem(null);

    const skill = parseSkillMarkdown(pasted, 'Pasted skill', 'pasted');
    show(skill ? [skill] : [], 'Write a little more: the skill needs a name or heading and some instructions.');
  };

  const importPicked = async () => {
    if (!skills) {
      return;
    }

    const chosen = skills.filter((_, index) => picked.has(index));
    const totals = { created: 0, updated: 0, skipped: [] as { name: string; reason: string }[] };

    setProblem(null);

    try {
      for (let index = 0; index < chosen.length; index += BATCH) {
        setBusy(`Importing ${Math.min(index + BATCH, chosen.length)} of ${chosen.length}…`);

        const data = await backend.importSkills(
          chosen.slice(index, index + BATCH).map(({ name, description, instructions, tags }) => ({
            name,
            description,
            instructions,
            tags,
          })),
          { visibility, replace },
        );

        totals.created += data.created;
        totals.updated += data.updated;
        totals.skipped.push(...data.skipped);
      }

      const parts = [
        totals.created ? `Added ${totals.created} skill${totals.created === 1 ? '' : 's'}` : '',
        totals.updated ? `updated ${totals.updated}` : '',
        totals.skipped.length ? `skipped ${totals.skipped.length} (${totals.skipped[0].reason.toLowerCase()})` : '',
      ].filter(Boolean);

      onImported(parts.join(', ') || 'Nothing imported');
    } catch (cause) {
      setProblem((cause as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const pickedFiles = (changed: ChangeEvent<HTMLInputElement>) => void fromFiles(changed.target.files);

  const tab = (id: ImportSource, label: string, icon: string) => (
    <button
      type="button"
      onClick={() => {
        setSource(id);
        setProblem(null);
      }}
      className={cx(
        'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px]',
        source === id
          ? 'bg-accent-500 text-onaccent'
          : 'bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
      )}
    >
      <span aria-hidden="true" className={icon} />
      {label}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal
      aria-label={pack ? 'Add a skill pack' : 'Import skills'}
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-[20px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-2xl">
        <header className="flex items-start justify-between gap-4 border-b border-devr-elements-borderColor px-6 py-5">
          <div>
            <h2 className="text-[18px] font-semibold text-devr-elements-textPrimary">
              {pack ? 'Add a skill pack' : 'Import skills'}
            </h2>
            <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">
              Markdown in, skills out. SKILL.md files (Agent Skills format), any .md file, ZIPs of skill folders, or a
              skill pack from a public GitHub repository. Pick which ones to keep before anything is saved.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md bg-transparent p-1 text-devr-elements-textTertiary hover:text-devr-elements-textPrimary"
          >
            <span className="i-ph:x text-[18px]" />
          </button>
        </header>

        {skills === null ? (
          <div className="space-y-4 px-6 py-5">
            <div className="flex flex-wrap gap-1.5">
              {tab('files', 'Files or ZIP', 'i-ph:upload-simple')}
              {tab('github', 'Skill pack from GitHub', 'i-ph:github-logo')}
              {tab('paste', 'Paste markdown', 'i-ph:text-aa')}
            </div>

            {source === 'files' && (
              <div
                onDragOver={(dragged) => dragged.preventDefault()}
                onDrop={(dropped) => {
                  dropped.preventDefault();
                  void fromFiles(dropped.dataTransfer.files);
                }}
                className="flex flex-col items-center gap-3 rounded-[16px] border border-dashed border-devr-elements-borderColor px-6 py-10 text-center"
              >
                <span className="i-ph:files text-[28px] text-devr-elements-textTertiary" />
                <p className="text-[13.5px] text-devr-elements-textSecondary">
                  Drop .md files or a .zip here. A ZIP can hold any number of skill folders.
                </p>
                <div className="flex gap-2 justify-center">
                  <button type="button" onClick={() => fileInput.current?.click()} className={secondaryButtonClass}>
                    Choose files
                  </button>
                  <button type="button" onClick={() => folderInput.current?.click()} className={secondaryButtonClass}>
                    Choose a folder
                  </button>
                </div>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  accept=".md,.markdown,.txt,.zip"
                  className="hidden"
                  onChange={pickedFiles}
                />
                <input
                  ref={folderInput}
                  type="file"
                  multiple
                  className="hidden"
                  {...({ webkitdirectory: '' } as Record<string, string>)}
                  onChange={pickedFiles}
                />
              </div>
            )}

            {source === 'github' && (
              <form
                className="space-y-2"
                onSubmit={(submitted) => {
                  submitted.preventDefault();
                  void fromGithub();
                }}
              >
                <div className="flex gap-2 items-stretch">
                  <input
                    value={github}
                    onChange={({ target }) => setGithub(target.value)}
                    placeholder="owner/repo, owner/repo#branch or a github.com link"
                    aria-label="GitHub repository"
                    className="min-w-0 flex-1 rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 py-2 text-[13.5px] text-devr-elements-textPrimary outline-none"
                  />
                  <button type="submit" disabled={!github.trim() || Boolean(busy)} className={primaryButtonClass}>
                    Find skills
                  </button>
                </div>
                <p className="text-[12px] text-devr-elements-textTertiary">
                  Public repositories only, up to 20 MB. Add …/tree/branch/folder to read one folder.
                </p>
              </form>
            )}

            {source === 'paste' && (
              <div className="flex flex-col gap-2">
                <textarea
                  value={pasted}
                  onChange={({ target }) => setPasted(target.value)}
                  rows={10}
                  placeholder={
                    '---\nname: Release notes\ndescription: How we write release notes\n---\n\nGroup changes by type…'
                  }
                  aria-label="Skill markdown"
                  className="w-full rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 py-2 font-mono text-[12.5px] text-devr-elements-textPrimary outline-none"
                />
                <button type="button" onClick={fromPaste} disabled={!pasted.trim()} className={primaryButtonClass}>
                  Preview
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="flex items-center gap-3 border-b border-devr-elements-borderColor px-6 py-3 text-[13px]">
              <label className="flex items-center gap-2 text-devr-elements-textPrimary">
                <input
                  type="checkbox"
                  checked={picked.size === skills.length}
                  onChange={({ target }) => setPicked(new Set(target.checked ? skills.keys() : []))}
                />
                {picked.size} of {skills.length} selected
              </label>
              {packInfo ? (
                <span className="min-w-0 truncate font-mono text-[11.5px] text-devr-elements-textTertiary">
                  {packInfo}
                </span>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setSkills(null);
                  setPackInfo(null);
                }}
                className="ml-auto bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
              >
                Back
              </button>
            </div>
            <ul className="min-h-0 flex-1 divide-y divide-devr-elements-borderColor overflow-y-auto">
              {skills.map((skill, index) => (
                <li key={`${index}:${skill.source}`}>
                  <label className="flex cursor-pointer items-start gap-3 px-6 py-3">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={picked.has(index)}
                      onChange={({ target }) => {
                        const next = new Set(picked);
                        next[target.checked ? 'add' : 'delete'](index);
                        setPicked(next);
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium text-devr-elements-textPrimary">
                        {skill.name}
                      </span>
                      <span className="line-clamp-2 text-[12.5px] text-devr-elements-textSecondary">
                        {skill.description || 'No description'}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[11px] text-devr-elements-textTertiary">
                        {skill.source} · {Math.max(1, Math.round(skill.instructions.length / 1000))}k characters
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <footer className="flex flex-wrap items-center gap-3 border-t border-devr-elements-borderColor px-6 py-4 text-[13px]">
              {backend.solo ? (
                <span className="text-devr-elements-textTertiary">Saved in this browser</span>
              ) : (
                <select
                  value={visibility}
                  onChange={(event) => setVisibility(event.target.value as 'team' | 'private')}
                  aria-label="Who can use them"
                  className="rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-2 py-1.5 text-devr-elements-textPrimary"
                >
                  <option value="team">Whole team</option>
                  <option value="private">Only me</option>
                </select>
              )}
              <label className="flex items-center gap-1.5 text-devr-elements-textSecondary">
                <input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} />
                Replace skills with the same name
              </label>
              <button
                type="button"
                disabled={picked.size === 0 || Boolean(busy)}
                onClick={() => void importPicked()}
                className={cx(primaryButtonClass, 'ml-auto')}
              >
                Import {picked.size}
              </button>
            </footer>
          </>
        )}

        {(busy || problem) && (
          <p
            className={cx(
              'border-t border-devr-elements-borderColor px-6 py-2.5 text-[12.5px]',
              problem ? 'text-devr-elements-icon-error' : 'text-devr-elements-textSecondary',
            )}
          >
            {problem ?? busy}
          </p>
        )}
      </div>
    </div>
  );
}
