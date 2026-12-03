'use client';

// app/components/NotesList.tsx
// The notes sidebar, shared by both views.
// It keeps its own small UI state (which colour is picked, what's typed,
// which note is being edited). The notes themselves belong to PdfReader,
// so changes go back up through the on… props.
// A note card doesn't know how to jump anywhere: it hands the whole note to
// onJump, and PdfReader decides where it is in the open view.
//
// CHANGED (visual overhaul): only the look.
//   - The header is h-12, level with PdfReader's top bar.
//   - Cards are white with a coloured stripe (was: the whole card tinted),
//     so a long list of notes is calm to scan.
//   - Edit / Delete are small icon buttons, like the sidebar's.

import { useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { Highlight, PendingSelection } from '@/app/types/paper';
import {
  HIGHLIGHT_BG,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_STRIPE,
  HIGHLIGHT_SWATCH,
} from '@/app/styles/highlightColors';
import {
  barPrimary,
  button,
  countPill,
  iconButton,
  sectionLabel,
  textarea,
} from '@/app/styles/ui';

export interface NotesListProps {
  highlights: Highlight[];
  selection: PendingSelection | null; // text selected but not saved yet (null = none)
  onSave: (color: Highlight['color'], note: string) => void;
  onDelete: (id: string) => void;
  onEdit: (id: string, note: string) => void;
  onJump: (highlight: Highlight) => void; // the whole note, not a page number
  describePlace: (highlight: Highlight) => string; // "Page 4", "Figure 2 caption · Page 5"…
}

export default function NotesList({
  highlights,
  selection,
  onSave,
  onDelete,
  onEdit,
  onJump,
  describePlace,
}: NotesListProps) {
  // ---------- New-note form ----------
  const [color, setColor] = useState<Highlight['color']>('yellow');
  const [noteInput, setNoteInput] = useState<string>('');

  const handleSave = () => {
    onSave(color, noteInput);
    setNoteInput('');
  };

  // ---------- Editing an existing note ----------
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState<string>('');

  const startEdit = (h: Highlight) => {
    setEditingId(h.id);
    setEditText(h.note ?? '');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditText('');
  };

  const saveEdit = (id: string) => {
    onEdit(id, editText);
    cancelEdit();
  };

  return (
    // CHANGED: w-80 (was w-96), the same width as the Figures panel beside it,
    // and a neutral-50 background like the library's sidebar.
    <aside className="flex h-full w-80 shrink-0 flex-col border-l border-neutral-200 bg-neutral-50">
      <h2 className={`${barPrimary} justify-between`}>
        <span className={sectionLabel}>Notes</span>
        <span className={countPill}>{highlights.length}</span>
      </h2>

      {/* Only shown while some text is selected */}
      {selection && (
        <div className="space-y-3 border-b border-neutral-200 bg-white p-4">
          {/* The selected text, shown the way it will be highlighted. */}
          <p
            className={`max-h-20 overflow-y-auto rounded px-1.5 py-0.5 font-serif text-sm leading-relaxed text-neutral-900 ${HIGHLIGHT_BG[color]}`}
          >
            {selection.text}
          </p>
          <div className="flex items-center gap-2">
            <span className="text-xs text-neutral-600">Colour</span>
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                title={c}
                aria-pressed={color === c}
                // CHANGED: the chosen colour gets a green ring with a white gap
                // (ring-offset), instead of a thick black border.
                className={`h-5 w-5 rounded-full transition-shadow ${HIGHLIGHT_SWATCH[c]} ${
                  color === c ? 'ring-2 ring-accent-700 ring-offset-2' : 'hover:ring-2 hover:ring-neutral-300 hover:ring-offset-2'
                }`}
              />
            ))}
          </div>
          <textarea
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            placeholder="Add a note (optional)…"
            rows={2}
            className={textarea}
          />
          <button
            type="button"
            onClick={handleSave}
            className={`${button('primary')} w-full`}
          >
            Save note
          </button>
        </div>
      )}

      {highlights.length === 0 && !selection && (
        // NEW: an empty panel now says how to make a note.
        <p className="px-4 py-6 text-center text-xs leading-relaxed text-neutral-600">
          Select text in the paper to highlight it and add a note.
        </p>
      )}

      <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {highlights.map((h) => (
          <li
            key={h.id}
            onClick={() => onJump(h)}
            // border-l-[3px] + HIGHLIGHT_STRIPE: the coloured stripe on the left.
            className={`group cursor-pointer rounded-lg border border-l-[3px] border-neutral-200 bg-white p-3 transition-shadow hover:shadow-sm ${
              HIGHLIGHT_STRIPE[h.color]
            }`}
          >
            {/* h-6: fixed height, so the row doesn't jump when the buttons appear. */}
            <div className="mb-1 flex h-6 items-center justify-between">
              <span className="text-[11px] font-medium text-neutral-600">{describePlace(h)}</span>
              <div className="flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation(); // don't also trigger the card's jump
                    startEdit(h);
                  }}
                  title="Edit note"
                  className={iconButton('sm')}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(h.id);
                  }}
                  title="Delete note"
                  className={`${iconButton('sm')} hover:!text-red-700`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* The quoted text in the reading serif, so quotes look like the paper.
                line-clamp-4: at most 4 lines, then "…" (the full text is in the paper). */}
            <p className="line-clamp-4 font-serif text-[13px] leading-relaxed text-neutral-800">
              {h.text}
            </p>

            {editingId === h.id ? (
              <div className="mt-2 space-y-2" onClick={(e) => e.stopPropagation()}>
                <textarea
                  autoFocus
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') cancelEdit();
                  }}
                  rows={2}
                  className={textarea}
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => saveEdit(h.id)}
                    className={button('primary', 'sm')}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={cancelEdit}
                    className={button('secondary', 'sm')}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              h.note && (
                // Your own words, set apart from the quote by a hairline.
                <p className="mt-2 border-t border-neutral-100 pt-2 text-xs leading-relaxed text-neutral-900">
                  {h.note}
                </p>
              )
            )}
          </li>
        ))}
      </ul>
    </aside>
  );
}
