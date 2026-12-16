import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { CalendarPlus, Clock, MoreHorizontal, NotebookPen, Pencil, Plus, RotateCw, Search, Trash2 } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  DataTable,
  Dialog,
  DropdownMenu,
  EmptyState,
  Input,
  PageHeader,
  Skeleton,
  SkeletonRows,
  StatCard,
  Textarea,
  useToast,
  type Column,
} from './components/ui';
import { api, ApiError, type Note } from './lib/api';

/*
 * The example screen: notes loaded from the API, with create, edit and delete,
 * and loading, empty, error and no-results states. Copy its shape for the
 * real app's screens, then remove it.
 */

const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const WEEK = 7 * 24 * 60 * 60 * 1000;

export default function Notes() {
  const toast = useToast();
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Note | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Note | null>(null);

  const load = () => {
    setLoadError('');
    setNotes(null);
    api<Note[]>('/notes')
      .then(setNotes)
      .catch((reason: Error) => setLoadError(reason.message));
  };

  useEffect(load, []);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (notes ?? []).filter((note) => `${note.title} ${note.body}`.toLowerCase().includes(needle));
  }, [notes, query]);

  const saved = (note: Note) => {
    const isNew = !notes?.some((existing) => existing.id === note.id);
    setNotes((current) => (isNew ? [note, ...(current ?? [])] : (current ?? []).map((existing) => (existing.id === note.id ? note : existing))));
    toast({ title: isNew ? 'Note added' : 'Note saved' });
  };

  const remove = async (note: Note) => {
    await api(`/notes/${note.id}`, { method: 'DELETE' });
    setNotes((current) => current?.filter((existing) => existing.id !== note.id) ?? null);
    toast({ title: 'Note deleted' });
  };

  const columns: Column<Note>[] = [
    {
      key: 'title',
      header: 'Note',
      cell: (note) => (
        <div className="min-w-0 max-w-xl">
          <p className="truncate">{note.title}</p>
          {note.body && <p className="mt-0.5 truncate text-[13px] font-normal text-muted">{note.body}</p>}
        </div>
      ),
    },
    { key: 'created', header: 'Created', cell: (note) => dateFormat.format(new Date(note.createdAt)) },
    { key: 'updated', header: 'Last edited', cell: (note) => dateFormat.format(new Date(note.updatedAt)) },
  ];

  const newNote = (
    <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
      New note
    </Button>
  );

  return (
    <>
      <PageHeader title="Notes" description="Everything you have written, saved to your account." actions={notes?.length ? newNote : undefined} />

      {loadError ? (
        <EmptyState
          icon={RotateCw}
          title="Notes could not be loaded"
          description={loadError}
          action={
            <Button variant="secondary" onClick={load}>
              Try again
            </Button>
          }
        />
      ) : notes === null ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
            {[0, 1, 2].map((index) => (
              <Skeleton key={index} className={index === 2 ? 'col-span-2 h-[104px] rounded-xl sm:col-span-1 sm:h-[118px]' : 'h-[104px] rounded-xl sm:h-[118px]'} />
            ))}
          </div>
          <SkeletonRows />
        </div>
      ) : notes.length === 0 ? (
        <EmptyState
          icon={NotebookPen}
          title="Write your first note"
          description="Notes keep ideas, meeting outcomes and plans in one place. They are saved to your account and ready on any device."
          action={newNote}
        />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
            <StatCard label="Notes" value={notes.length} icon={NotebookPen} />
            <StatCard
              label="Added this week"
              value={notes.filter((note) => Date.now() - Date.parse(note.createdAt) < WEEK).length}
              icon={CalendarPlus}
            />
            <StatCard
              className="col-span-2 sm:col-span-1"
              label="Last edited"
              value={dateFormat.format(new Date(Math.max(...notes.map((note) => Date.parse(note.updatedAt)))))}
              icon={Clock}
            />
          </div>

          <Input
            type="search"
            aria-label="Search notes"
            placeholder="Search notes"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            leading={<Search />}
            className="sm:max-w-xs"
          />

          {shown.length === 0 ? (
            <EmptyState
              icon={Search}
              title="No matching notes"
              description={`Nothing matches "${query.trim()}". Try another word.`}
              action={
                <Button variant="secondary" onClick={() => setQuery('')}>
                  Clear search
                </Button>
              }
            />
          ) : (
            <DataTable
              caption="Notes"
              columns={columns}
              rows={shown}
              rowKey={(note) => note.id}
              onRowClick={setEditing}
              actions={(note) => (
                <DropdownMenu
                  label={`Actions for ${note.title}`}
                  trigger={<MoreHorizontal />}
                  items={[
                    { label: 'Edit', icon: Pencil, onSelect: () => setEditing(note) },
                    { separator: true },
                    { label: 'Delete', icon: Trash2, tone: 'danger', onSelect: () => setDeleting(note) },
                  ]}
                />
              )}
            />
          )}
        </div>
      )}

      <NoteDialog note={editing} onClose={() => setEditing(null)} onSaved={saved} />
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this note?"
        description={deleting ? `"${deleting.title}" will be deleted. This cannot be undone.` : undefined}
        onConfirm={() => remove(deleting!)}
      />
    </>
  );
}

/* Create or edit a note, with inline validation and the server's field errors. */
function NoteDialog({ note, onClose, onSaved }: { note: Note | 'new' | null; onClose: () => void; onSaved: (note: Note) => void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const existing = note && note !== 'new' ? note : null;

  useEffect(() => {
    setTitle(existing?.title ?? '');
    setBody(existing?.body ?? '');
    setErrors({});
  }, [note, existing]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();

    if (!title.trim()) {
      setErrors({ title: 'Add a title' });
      return;
    }

    setBusy(true);
    setErrors({});

    try {
      const json = { title, body };
      onSaved(
        existing
          ? await api<Note>(`/notes/${existing.id}`, { method: 'PATCH', json })
          : await api<Note>('/notes', { method: 'POST', json }),
      );
      onClose();
    } catch (reason) {
      const fields = reason instanceof ApiError ? reason.fields : {};
      setErrors({ title: fields.title?.[0] ?? '', body: fields.body?.[0] ?? '', form: (reason as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={note !== null}
      onClose={() => !busy && onClose()}
      title={existing ? 'Edit note' : 'New note'}
      description={existing ? undefined : 'Saved to your account as soon as you add it.'}
    >
      <form id="note-form" onSubmit={submit} noValidate className="space-y-4 pb-2">
        <Input label="Title" value={title} onChange={(event) => setTitle(event.target.value)} error={errors.title} autoFocus />
        <Textarea
          label={
            <>
              Details <span className="font-normal text-muted">(optional)</span>
            </>
          }
          value={body} onChange={(event) => setBody(event.target.value)} error={errors.body} />
        {errors.form && !errors.title && !errors.body && (
          <p role="alert" className="text-sm text-danger">
            {errors.form}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            {existing ? 'Save changes' : 'Add note'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
