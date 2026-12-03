'use client';

// app/components/MarkedText.tsx
// NEW: draws a piece of text with any notes on it highlighted.
// Used by ReadingView (paragraphs) and FiguresPanel (captions), so a
// highlight looks the same in both places.

import { Fragment } from 'react';
import { HIGHLIGHT_BG } from '@/app/styles/highlightColors';
import { NoteMark, splitByMarks } from '@/app/services/notes/readingViewNotes';

export interface MarkedTextProps {
  text: string;
  offset: number; // where this text starts inside its block (0 for a caption)
  marks: NoteMark[]; // the block's marks, in block positions
}

export default function MarkedText({ text, offset, marks }: MarkedTextProps) {
  // Most text has no notes: draw it as it is and skip the work below.
  if (marks.length === 0) return <>{text}</>;

  const segments = splitByMarks(offset, offset + text.length, marks);

  return (
    <>
      {segments.map((seg) => {
        // seg.start/end are block positions; subtract offset for this text's own.
        const part = text.slice(seg.start - offset, seg.end - offset);

        // Fragment with a key: a plain bit of text in a list needs a key too.
        if (seg.marks.length === 0)
          return <Fragment key={seg.start}>{part}</Fragment>;

        // If notes overlap, the newest one's colour shows (it was added last).
        const top = seg.marks[seg.marks.length - 1];
        return (
          <mark
            key={seg.start}
            // Every note covering this part, separated by spaces. PdfReader finds a
            // note with the CSS selector [data-note-ids~="<id>"], where ~= means
            // "one of the space-separated words is exactly this".
            data-note-ids={seg.marks.map((m) => m.noteId).join(' ')}
            className={`rounded-sm text-inherit ${HIGHLIGHT_BG[top.color]}`}
          >
            {part}
          </mark>
        );
      })}
    </>
  );
}
