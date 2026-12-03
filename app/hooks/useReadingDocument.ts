// app/hooks/useReadingDocument.ts
// Gives PdfReader the reading document for one paper.
//   - Already saved (and made by the current converter version)? Use it. Instant.
//   - Not saved yet, or saved by an older converter? Build it, then save it.
// Like managePapers.ts, this hook sits between the services (which fetch and
// convert) and the components (which only draw).

import { useEffect, useState } from 'react';
import { Paper } from '../types/paper';
import {
  READING_DOC_VERSION,
  ReadingDocument,
  ReadyReadingDocument,
} from '../types/readingDocument';
import { getReadingDoc, saveReadingDoc } from '../services/paperRepository';
import { buildReadingDocument } from '../services/reading/buildReadingDocument';

// Replaces three different states - One value can never be “loading” and “ready” at once
export type ReadingState =
  | { kind: 'loading'; message: string } // checking / converting; message says which step
  | { kind: 'ready'; doc: ReadyReadingDocument } // the text is ready to draw
  | { kind: 'failed'; reason: string } // conversion finished but couldn't work (saved)
  | { kind: 'error'; message: string }; // something went wrong this time (not saved)

const CHECKING: ReadingState = {
  // if ReadingState is loading, message is always this.
  kind: 'loading',
  message: 'Checking for a saved reading view…',
};

/**
 * @param paper   - the open paper
 * @param fileUrl - the signed PDF link PdfReader already fetched (null until it arrives)
 */
export function useReadingDocument(
  paper: Paper,
  fileUrl: string | null
): ReadingState {
  const [state, setState] = useState<ReadingState>(CHECKING);

  useEffect(() => {
    if (!fileUrl) return; // wait for the PDF link

    // Same protection as PdfReader's link effect: if the reader closes or
    // switches paper mid-conversion, a late answer is ignored.
    let cancelled = false;

    // If ReadingDocument is finished, set ReadingState into ready.
    const show = (doc: ReadingDocument) => {
      if (doc.status === 'ready') setState({ kind: 'ready', doc });
      else setState({ kind: 'failed', reason: doc.reason });
    };

    // useEffect can't be async itself, so we define an async function inside
    // and call it straight away.
    async function load(url: string) {
      try {
        setState(CHECKING);

        // 1. Is there a saved document?
        const saved = await getReadingDoc(paper.id);
        if (cancelled) return;
        // CHANGED (bug fix): "!saved.retryOnline" = and it ISN'T a stand-in made
        // from the PDF because Europe PMC or bioRxiv timed out. A stand-in is
        // shown only until a rebuild gets the online text.
        if (saved && saved.version === READING_DOC_VERSION && !saved.retryOnline) {
          // Checks if the saved version is the same version as the reading doc version.
          show(saved);
          return; // ends load function if saved document exists
        }

        // 2. Otherwise build it, reporting each step to the screen.
        const built = await buildReadingDocument(paper, url, (message) => {
          if (!cancelled) setState({ kind: 'loading', message });
        });

        // 3. Save it even if the reader was closed meanwhile: the work is done,
        // so the next open will be instant. A failed save only costs a rebuild
        // next time, so we log it instead of showing an error.
        saveReadingDoc(paper.id, built).catch((err) =>
          console.warn('Reading view built, but could not be saved:', err)
        );

        if (!cancelled) show(built);
      } catch (err) {
        // e.g. network trouble. Not saved, so it will simply try again next open.
        console.error('Could not build the reading view:', err);
        if (!cancelled) {
          setState({
            kind: 'error',
            message: 'Could not build the reading view.',
          });
        }
      }
    }

    // Calls load function (just defined above) with fileUrl.
    load(fileUrl); // fileUrl is a parameter of useReadingDocument

    return () => {
      cancelled = true;
    };
  }, [paper.id, fileUrl]);

  return state; // returns loading state.
}
