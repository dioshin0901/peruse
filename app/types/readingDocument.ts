// app/types/readingDocument.ts
// The shape of a paper in "reading mode": the paper's text, rebuilt as a
// small JSON tree that the reading view can draw.
//
// Like paper.ts and collection.ts, this file contains (almost) no running code.
// It only DESCRIBES data, so TypeScript can check every other file against it.
// Every source (Europe PMC, bioRxiv, the PDF itself) must produce this same shape,
// so the reading view never needs to know where the text came from.
//
// The tree, from the inside out:
//   Span      → a small piece of text ("as shown in ", "Fig. 2B", ", the knockout")
//   Paragraph → a list of spans
//   Section   → a heading plus paragraphs (and maybe sub-sections)
//   ReadingDocument → the whole paper: abstract, sections, figures, tables

// ---------- Version ----------

// "export const" makes a real value (a number) that other files can import.
// Raise this to 2, 3… whenever the converter gets better. A saved document with
// an older number is rebuilt the next time the paper is opened (Stage 3).
export const READING_DOC_VERSION = 20; // 20: retry online sources after a timeout (and 19: PDF figure crops widened to the figure's real width)

// ---------- Small building blocks ----------

// A "union type": the value must be EXACTLY one of these four strings.
// A typo like 'figureref' is caught by TypeScript before the app even runs.
export type SpanKind = 'text' | 'figureRef' | 'tableRef' | 'citation';

// Where the text came from. Shown to you later as a small banner.
export type ReadingSource = 'europepmc' | 'biorxiv' | 'pdf';

// One piece of text inside a paragraph.
// Most spans are plain 'text'. The special ones are what make reading mode
// clickable: "Fig. 2B" becomes { text: 'Fig. 2B', kind: 'figureRef', target: 'fig2', panel: 'B' }.
export interface Span {
  text: string; // the exact characters shown on screen
  kind: SpanKind; // what sort of span this is (see SpanKind above)
  target?: string; // "?" = optional. The id it points to: 'fig2', 'tab1', or a reference id
  panel?: string; // optional panel letter, e.g. 'B' in "Fig. 2B"
}

// One paragraph of body text.
// Its plain text is simply all its spans' text joined together.
export interface Paragraph {
  id: string; // e.g. 'p12'. Highlights in reading mode will point at this id (Stage 6)
  spans: Span[]; // "Span[]" = an array of Span objects
  pageNumber?: number; // only known when the text came from the PDF
}

// One heading and everything under it.
export interface Section {
  id: string; // e.g. 's3'
  heading: string; // e.g. 'Results'
  level: number; // 1 = a main heading like Results, 2 = a subheading inside it
  paragraphs: Paragraph[];
  // A Section can contain more Sections. A type that refers to itself is called
  // "recursive", exactly like your collections (a folder inside a folder).
  subsections: Section[];
}

// NEW (Step 4): where a figure sits on its PDF page, as FRACTIONS of the page
// (0 = left/top edge, 1 = right/bottom edge), the same convention your
// highlight rects use. Kept so a figure can be re-cropped later.
export interface FigureBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

// One figure: what the Figures & Tables panel shows.
export interface Figure {
  // For PDF conversions: predictable, e.g. 'fig2'. For XML: the XML's own id,
  // because that's what the "Fig. 2B" links in the XML text point at.
  id: string;
  label: string; // e.g. 'Figure 2'
  caption: string;
  // CHANGED: two possible pictures, tried in this order by the panel:
  image?: string; // a web address from the online source (Europe PMC)
  crop?: string; // a Storage path: the figure cropped out of YOUR PDF and saved
  cropError?: string; // NEW: why there's no crop, shown in the panel ("Not found in the PDF")
  graphic?: string; // NEW: the picture's file name in the XML
  pageNumber?: number; // PDF page the figure is on (PDF conversions only)
  box?: FigureBox; // where on that page it was cropped from
}

// One table.
export interface Table {
  id: string; // e.g. 'tab1'
  label: string; // e.g. 'Table 1'
  caption: string;
  // A grid of cell text: string[][] means "an array of rows, each row an array of strings".
  // [['Gene', 'Fold change'], ['Runx1', '2.4']]. Only XML provides this.
  rows?: string[][];
  crop?: string; // CHANGED (was image): a picture cropped from the PDF, when there are no rows
  cropError?: string; // NEW: why there's no crop
  pageNumber?: number;
  box?: FigureBox;
}

/**
 * NEW: a figure or table's "key", used to match the same figure across
 * sources: "Figure 2" in XML and "Fig. 2 |" in the PDF both give "fig2".
 * "Extended Data Fig. 1" → "edfig1", "Table 3" → "tab3".
 * Returns undefined when the label has no number.
 */
export function figureKey(label: string): string | undefined {
  const m = label.match(
    /^(extended\s+data\s+)?(fig(?:ure)?s?\.?|table)\s*(S?\d+)/i
  );
  if (!m) return undefined;
  const kind = /^table/i.test(m[2]) ? 'tab' : 'fig';
  return `${m[1] ? 'ed' : ''}${kind}${m[3].toLowerCase()}`;
}

// ---------- The whole document ----------

// The fields every reading document has, whether conversion worked or not.
// It isn't exported: it's only a building block for the two types below.
interface ReadingDocumentBase {
  version: number; // compared with READING_DOC_VERSION above
  source: ReadingSource;
  sourceId?: string; // the PMCID or bioRxiv version, for rebuilding later
  createdAt: number; // when it was converted (Date.now(), like addedAt on Paper)
  // NEW (bug fix): true when an online source (Europe PMC, bioRxiv) failed with an
  // error, like a timeout, so this came from the PDF as a stand-in. The reader
  // then rebuilds it next time instead of keeping it for good.
  retryOnline?: boolean;
}

// A successful conversion.
// "extends" copies in every field from ReadingDocumentBase, then adds more.
export interface ReadyReadingDocument extends ReadingDocumentBase {
  status: 'ready';
  abstract: Paragraph[];
  sections: Section[];
  figures: Figure[];
  tables: Table[];
}

// A failed conversion, e.g. a scanned PDF with no text layer.
// Saving the failure stops the app retrying the same PDF every time you open it.
export interface FailedReadingDocument extends ReadingDocumentBase {
  status: 'failed';
  reason: string; // e.g. 'This PDF has no text layer'
}

// A ReadingDocument is ONE OF the two above. The "status" field tells them apart,
// which TypeScript calls a "discriminated union". After you check
//   if (doc.status === 'ready') { ... }
// TypeScript knows that inside the braces doc has sections, figures and tables,
// and it stops you reading doc.sections on a failed document by mistake.
export type ReadingDocument = ReadyReadingDocument | FailedReadingDocument;
