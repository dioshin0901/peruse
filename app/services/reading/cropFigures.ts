// app/services/reading/cropFigures.ts
// NEW (Step 4): cuts each figure out of your PDF and saves it as a picture.
//
// How a crop works:
//   1. pdf.js draws the page onto an invisible <canvas>, at twice normal size
//      so the crop stays sharp.
//   2. A second, smaller canvas copies just the figure's box from it.
//   3. That canvas becomes a PNG file, saved to Storage (figureStorage.ts).
// Drawing the page (not pulling out embedded images) means charts drawn as
// lines are captured too, not just photos.
//
// This runs in the browser, because <canvas> only exists there.

import { pdfjs } from 'react-pdf';
import { Paper } from '../../types/paper';
import { downloadEuropePmcImages } from './europePmc';
import {
  FigureBox,
  ReadyReadingDocument,
  figureKey,
} from '../../types/readingDocument';
import { deleteFigureImages, uploadFigureImage } from '../figureStorage';
import { findPdfFigures } from './pdfToReading';

// Same worker setting as the other pdf.js files.
pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;

const SCALE = 2; // draw pages at 2× so crops stay sharp on high-resolution screens

// One thing to crop: a file-safe name ("fig2"), and where it is.
interface CropJob {
  name: string;
  pageNumber: number;
  box: FigureBox;
}

// canvas.toBlob uses a callback; this wraps it in a Promise so we can `await` it.
function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('Could not make a PNG')),
      'image/png'
    );
  });
}

// NEW (bug fix): settings for widenToInk below.
const INK_LEVEL = 235; // a pixel darker than this (0 = black, 255 = white) in any colour counts as ink
const MAX_BLANK = 0.03; // stop widening at a blank strip wider than 3% of the page
const MIN_WIDTH = 0.6; // only widen figures that are already at least 60% of the page wide
const PADDING = 0.005; // a little white space around the result (0.5% of the page)

/**
 * NEW (bug fix): widens a figure's box sideways to where its ink actually ends.
 * pdfToReading only reads TEXT, so it sizes a full-width figure to the text
 * column. Many figures are wider than the text (Europe PMC manuscripts: text
 * from 14% to 86% of the page, figures out to 95%), so their sides were cut off.
 * Here we look at the drawn page instead: starting from the box's edges, we move
 * outwards one pixel column at a time while we keep finding ink, and stop at the
 * first blank strip wider than MAX_BLANK. Figure panels have small gaps between
 * them, so they're all reached; a margin watermark sits far away, so it isn't.
 *
 * Narrow (one-column) figures are left alone: they sit beside the other
 * column's text, which would be swallowed if we widened them.
 *
 * Works in pixels on the drawn page, and returns the new box as page fractions.
 */
function widenToInk(
  pageCanvas: HTMLCanvasElement,
  pageContext: CanvasRenderingContext2D,
  box: FigureBox
): FigureBox {
  if (box.width < MIN_WIDTH) return box;

  const W = pageCanvas.width;
  const top = Math.round(box.y * pageCanvas.height);
  const height = Math.max(1, Math.round(box.height * pageCanvas.height));
  if (top < 0 || top + height > pageCanvas.height) return box; // outside the page: leave it

  // getImageData gives every pixel in the figure's band (full page width) as one
  // long list of numbers: red, green, blue, alpha (opacity) for each pixel in turn.
  const pixels = pageContext.getImageData(0, top, W, height).data;

  // For each pixel column across the page: is there ANY ink in it, top to bottom?
  const hasInk: boolean[] = new Array(W).fill(false);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < W; col++) {
      if (hasInk[col]) continue; // already known, skip the work
      const i = (row * W + col) * 4; // where this pixel's 4 numbers start
      const opaque = pixels[i + 3] > 10; // see-through pixels are blank, whatever their colour
      const dark =
        pixels[i] < INK_LEVEL || pixels[i + 1] < INK_LEVEL || pixels[i + 2] < INK_LEVEL;
      if (opaque && dark) hasInk[col] = true;
    }
  }

  const maxBlank = Math.round(W * MAX_BLANK); // the widest gap we step over, in pixels

  // Walk left from the box's left edge. `blank` counts blank columns in a row.
  let left = Math.round(box.x * W);
  for (let col = left - 1, blank = 0; col >= 0 && blank <= maxBlank; col--) {
    if (hasInk[col]) {
      left = col; // ink here: the figure reaches at least this far
      blank = 0;
    } else {
      blank++;
    }
  }

  // The same, walking right from the box's right edge.
  let right = Math.round((box.x + box.width) * W);
  for (let col = right, blank = 0; col < W && blank <= maxBlank; col++) {
    if (hasInk[col]) {
      right = col + 1; // + 1: the right edge is just AFTER the last inked column
      blank = 0;
    } else {
      blank++;
    }
  }

  // A little padding, kept inside the page.
  const pad = Math.round(W * PADDING);
  left = Math.max(0, left - pad);
  right = Math.min(W, right + pad);

  // { ...box, … } = a copy of box with x and width replaced (y and height stay).
  return { ...box, x: left / W, width: (right - left) / W };
}

// An error's message as plain text, whatever kind of error it is.
// (Supabase errors are objects with a `message`; others may be anything.)
function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err)
    return String(err.message);
  return String(err);
}

/**
 * Crop and save a list of figures.
 * CHANGED: returns two Maps: name → Storage path for the ones that worked, and
 * name → error message for the ones that didn't (shown in the panel).
 * A figure that fails is skipped, so one bad crop doesn't stop the rest.
 * NEW (bug fix): also returns name → the box actually cropped (after widenToInk).
 */
async function cropAndSave(
  pdfUrl: string,
  paperId: string,
  jobs: CropJob[],
  onProgress?: (message: string) => void
): Promise<{
  saved: Map<string, string>;
  errors: Map<string, string>;
  boxes: Map<string, FigureBox>;
}> {
  const saved = new Map<string, string>();
  const errors = new Map<string, string>();
  const boxes = new Map<string, FigureBox>(); // NEW
  if (jobs.length === 0) return { saved, errors, boxes };

  const loadingTask = pdfjs.getDocument({ url: pdfUrl });
  const pdf = await loadingTask.promise;

  try {
    // Several figures can share a page: draw each page only once.
    const pageNumbers = [...new Set(jobs.map((j) => j.pageNumber))]; // Set removes duplicates
    let done = 0;

    for (const pageNumber of pageNumbers) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: SCALE });

      // 1. Draw the whole page onto a canvas that's never shown.
      const pageCanvas = document.createElement('canvas');
      pageCanvas.width = Math.ceil(viewport.width);
      pageCanvas.height = Math.ceil(viewport.height);
      // CHANGED: willReadFrequently tells the browser we'll read pixels back
      // (widenToInk's getImageData), so it keeps the canvas where that's fast.
      const pageContext = pageCanvas.getContext('2d', { willReadFrequently: true });
      if (!pageContext) continue;
      await page.render({ canvasContext: pageContext, viewport }).promise;

      for (const job of jobs.filter((j) => j.pageNumber === pageNumber)) {
        done++;
        onProgress?.(`Saving figure ${done} of ${jobs.length}…`);
        try {
          // NEW (bug fix): widen the box to the figure's real width first.
          const box = widenToInk(pageCanvas, pageContext, job.box);
          boxes.set(job.name, box);

          // 2. Copy the box (fractions of the page → pixels) onto a canvas of its own.
          // CHANGED: uses the widened `box`, not job.box.
          const sx = box.x * pageCanvas.width;
          const sy = box.y * pageCanvas.height;
          const sw = box.width * pageCanvas.width;
          const sh = box.height * pageCanvas.height;
          const crop = document.createElement('canvas');
          crop.width = Math.max(1, Math.round(sw));
          crop.height = Math.max(1, Math.round(sh));
          // drawImage(source, source x, y, w, h, destination x, y, w, h)
          crop
            .getContext('2d')
            ?.drawImage(
              pageCanvas,
              sx,
              sy,
              sw,
              sh,
              0,
              0,
              crop.width,
              crop.height
            );

          // 3. PNG → Storage.
          const path = await uploadFigureImage(
            paperId,
            job.name,
            await canvasToPng(crop)
          );
          saved.set(job.name, path);
        } catch (err) {
          console.warn(`Could not save ${job.name}:`, err);
          errors.set(job.name, `Could not save: ${messageOf(err)}`);
        }
      }
      page.cleanup(); // free the page's memory before the next one
    }
  } finally {
    loadingTask.destroy();
  }
  return { saved, errors, boxes };
}

/**
 * Give a reading document's figures (and picture-only tables) their crops.
 * Changes `doc` in place. Never throws: figures without a crop just show
 * their caption.
 *
 *   PDF conversion → the figures already carry crop boxes from pdfToReading.
 *   XML (online)   → the boxes come from scanning your PDF's captions, then each
 *                    is matched to the XML figure with the same key
 *                    ("Figure 2" in the XML ↔ "Fig. 2 |" in the PDF → "fig2").
 */
export async function addFigureImages(
  doc: ReadyReadingDocument,
  paper: Paper,
  pdfUrl: string,
  onProgress?: (message: string) => void
): Promise<void> {
  try {
    // A rebuild starts clean: remove crops saved by an earlier conversion.
    await deleteFigureImages(paper.id).catch((err) =>
      console.warn('Old figure images could not be removed:', err)
    );

    // NEW (bugfix #2): Europe PMC papers → the journal's own pictures first.
    // If the download fails, nothing is lost: the PDF crop below still runs.
    if (doc.source === 'europepmc' && doc.sourceId) {
      onProgress?.('Downloading figures from Europe PMC…');
      try {
        const images = await downloadEuropePmcImages(doc.sourceId);
        for (const figure of doc.figures) {
          const picture = figure.graphic
            ? images.get(figure.graphic)
            : undefined;
          if (!picture) continue; // not in the zip → this one gets cropped from the PDF
          const name =
            figureKey(figure.label) ?? figure.id.replace(/[^a-z0-9_-]/gi, '_');
          figure.crop = await uploadFigureImage(paper.id, name, picture);
        }
      } catch (err) {
        console.warn(
          'Europe PMC figures could not be downloaded; cropping from the PDF:',
          err
        );
      }
    }

    // Everything that might need a picture. Tables with rows from XML don't:
    // they're drawn as real tables.
    // CHANGED: figures that already got a picture from Europe PMC don't need cropping.
    const items = [
      ...doc.figures.filter((f) => !f.crop),
      ...doc.tables.filter((t) => !t.rows),
    ];

    // Where each one is in the PDF: for PDF conversions it's already known;
    // for XML, scan the PDF's captions and match by key.
    if (doc.source !== 'pdf' && items.length > 0) {
      onProgress?.('Finding figures in the PDF…');
      const found = await findPdfFigures(pdfUrl);
      const byKey = new Map(
        [...found.figures, ...found.tables].map((f) => [f.id, f])
      );
      for (const item of items) {
        const key = figureKey(item.label);
        const match = key ? byKey.get(key) : undefined;
        if (match) {
          item.pageNumber = match.pageNumber;
          item.box = match.box;
        }
      }
    }

    // One crop job per item that has a box. The file name: the item's key
    // ("fig2"), or for PDF conversions its id (which IS the key).
    const jobs: CropJob[] = [];
    const nameOf = new Map<object, string>();
    for (const item of items) {
      const name =
        figureKey(item.label) ?? item.id.replace(/[^a-z0-9_-]/gi, '_');
      if (item.box && item.pageNumber) {
        jobs.push({ name, pageNumber: item.pageNumber, box: item.box });
        nameOf.set(item, name);
      } else {
        // NEW: say why there won't be a picture.
        item.cropError = item.pageNumber
          ? 'Found the caption, but not the figure on its page'
          : 'Not found in the PDF';
      }
    }

    const { saved, errors, boxes } = await cropAndSave(
      pdfUrl,
      paper.id,
      jobs,
      onProgress
    );
    for (const item of items) {
      const name = nameOf.get(item);
      if (!name) continue;
      item.crop = saved.get(name);
      item.box = boxes.get(name) ?? item.box; // NEW: remember the widened box, if it was made
      if (!item.crop)
        item.cropError = errors.get(name) ?? 'Could not crop this figure';
    }

    // NEW: one line in the console summing up, so it's easy to see what happened.
    console.log(
      `Figures for "${paper.title ?? paper.fileName}": ${
        items.length
      } found, ` + `${jobs.length} located in the PDF, ${saved.size} saved.`
    );
  } catch (err) {
    console.warn('Figures could not be cropped:', err);
    // NEW: the reason goes on every figure that has no picture, for the panel.
    const reason = `Could not crop: ${messageOf(err)}`;
    for (const item of [...doc.figures, ...doc.tables]) {
      if (!item.crop && !item.cropError) item.cropError = reason;
    }
  }
}
