// Represents each uploaded PDF paper document

export interface Paper {
  id: string; // Primary key stored in IndexedDB (`paper_${id}`)
  collectionId: string | null; // Belongs to a specific library/collection
  title?: string;
  // CHANGED (step 4): may now be filled in from Europe PMC by the graph view.
  // undefined = never looked up, '' = looked up, Europe PMC has none.
  abstract?: string;
  authors?: string[];
  doi?: string;
  year?: string;
  publishedDate?: string;
  journal?: string;
  references?: string[]; // normalized DOIs this paper cites (from Crossref); [] = looked up, none found
  citationCount?: number;
  vol?: string;
  no?: string;
  page?: string;
  fileName: string; // Display title (e.g. "CRISPR_cas9_study.pdf")
  filePath: string; // Native browser File object stored directly in IndexedDB
  highlights: Highlight[]; // Array of annotations synced with this paper
  addedAt: number; // Creation timestamp used to sort your reference library
}

// Represents a single color-coded annotation.
// CHANGED: a note can now be made in the PDF view OR the reading view.
// Either way it's ONE Highlight, and both views find it by its `text`.

export interface Highlight {
  id: string; // Unique ID for deletion/lookup
  paperId: string;
  // CHANGED: optional. A note made in the reading view from Europe PMC text
  // has no PDF page until the PDF view finds its text.
  pageNumber?: number;
  text: string; // The exact text highlighted by the user (what both views search for)
  color: 'yellow' | 'green' | 'red' | 'blue'; // Biological taxonomy color
  note?: string; // Optional custom note attached to highlight
  timestamp: number; // When the note was created
  rects?: HighlightRect[]; // Where to draw it in the PDF. Only notes made in the PDF view have these.
  anchor?: ReadingAnchor; // NEW: where it was made in the reading view (reading-view notes only)
}

// Object to store the location of the highlight, as fractions of the page (0 to 1), not pixels.
export interface HighlightRect {
  x: number; // distance from the page's left edge
  y: number; // distance from the page's top edge
  width: number;
  height: number;
}

// NEW: where a note starts in the reading view.
// Used as a hint: if the same words appear twice, this picks the right one.
export interface ReadingAnchor {
  blockId: string; // a paragraph id ('p12') or a caption ('caption-fig2')
  offset: number; // how many characters into that block the selection starts
}

// MOVED here from PdfPagesView, because three views now make selections.
// A text selection that hasn't been saved as a note yet.
//   From the PDF view:     text + pageNumber + rects
//   From the reading view: text + anchor (+ pageNumber when the paragraph knows it)
export interface PendingSelection {
  text: string;
  pageNumber?: number;
  rects?: HighlightRect[];
  anchor?: ReadingAnchor;
}
