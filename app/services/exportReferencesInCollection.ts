// app/services/exportReferencesInCollection.ts
// Turns a list of Paper objects into citation text (BibTeX or RIS) and
// downloads it as a file. This file has no React in it: it only takes data in
// and gives text out, so the hook (manageLibrary.ts) can call it.

import { Paper } from '../types/paper';

// ---------- Formats ----------

// CHANGED: a "union type" listing the formats the export menu offers.
// TypeScript rejects any other string, so a typo like 'bibtext' is caught early.
export type CitationFormat = 'bibtex' | 'ris';

// ---------- Small helpers ----------

// CHANGED: Paper.title is optional ("title?: string"), so it may be undefined.
// Fall back to the PDF's file name without ".pdf", so a citation never says "undefined".
function getTitle(paper: Paper): string {
  return paper.title?.trim() || paper.fileName.replace(/\.pdf$/i, '');
}

// CHANGED: removes "https://doi.org/" (or "doi.org/", or "doi:") from the front of a DOI,
// so both formats get the bare form, e.g. "10.1038/s41586-020-2649-2".
function cleanDoi(doi: string): string {
  return doi.replace(/^(https?:\/\/)?(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');
}

// NEW: LaTeX treats & % $ # _ as special characters. A title like
// "Wnt & Notch signalling" would break the user's LaTeX document, so each one gets a "\" in front.
function escapeBibTeX(text: string): string {
  return text.replace(/([&%$#_])/g, '\\$1');
}

// ---------- 1. BIBTEX ----------
// Used by LaTeX, Overleaf, Zotero and Mendeley.
// Each paper becomes one block:  @article{Key, field = {value}, ... }
export function exportToBibTeX(papers: Paper[]): string {
  return papers
    .map((paper) => {
      // Citation key, e.g. "Doudna2014_a1b2": first author's surname + year + 4 chars of the id.
      // "?." stops safely if authors is missing; "|| 'Unknown'" is the fallback.
      const firstAuthorLastName =
        paper.authors?.[0]?.trim().split(/\s+/).pop() || 'Unknown';
      const cleanAuthorKey = firstAuthorLastName.replace(/[^a-zA-Z]/g, '') || 'Unknown';
      const yearKey = paper.year || 'NoYear';
      const citationKey = `${cleanAuthorKey}${yearKey}_${paper.id.slice(0, 4)}`;

      // BibTeX wants authors joined with " and ".
      const formattedAuthors =
        paper.authors && paper.authors.length > 0
          ? paper.authors.map(escapeBibTeX).join(' and ')
          : 'Unknown Author';

      // "string[]" = an array of strings. Each one is one "field = {value}" line.
      const fields: string[] = [
        `  author = {${formattedAuthors}}`,
        `  title = {${escapeBibTeX(getTitle(paper))}}`,
      ];

      // CHANGED: was paper.publisher, a field that doesn't exist on Paper. It's "journal".
      if (paper.journal) fields.push(`  journal = {${escapeBibTeX(paper.journal)}}`);
      if (paper.year) fields.push(`  year = {${paper.year}}`);
      if (paper.vol) fields.push(`  volume = {${paper.vol}}`);
      if (paper.no) fields.push(`  number = {${paper.no}}`);
      // BibTeX writes page ranges with a double dash: "123--130".
      if (paper.page) fields.push(`  pages = {${paper.page.replace(/\s*[-–—]+\s*/, '--')}}`);
      if (paper.doi) fields.push(`  doi = {${cleanDoi(paper.doi)}}`);

      // "\n" is a line break. fields.join(',\n') puts a comma + line break between fields.
      return `@article{${citationKey},\n${fields.join(',\n')}\n}`;
    })
    .join('\n\n'); // a blank line between papers
}

// ---------- 2. RIS ----------
// Used by EndNote, Mendeley, Zotero and RefWorks.
// One "TAG  - value" per line; every reference starts with TY and ends with ER.
export function exportToRIS(papers: Paper[]): string {
  return papers
    .map((paper) => {
      const lines: string[] = ['TY  - JOUR']; // TY = type: journal article

      lines.push(`TI  - ${getTitle(paper)}`);

      // RIS wants one AU line per author.
      paper.authors?.forEach((author) => lines.push(`AU  - ${author}`));

      // CHANGED: publisher → journal (same reason as in BibTeX).
      if (paper.journal) lines.push(`JO  - ${paper.journal}`);
      if (paper.year) lines.push(`PY  - ${paper.year}`);
      if (paper.vol) lines.push(`VL  - ${paper.vol}`);
      if (paper.no) lines.push(`IS  - ${paper.no}`);

      // CHANGED: RIS has separate start (SP) and end (EP) page tags,
      // so "123-130" is split at the dash into ["123", "130"].
      if (paper.page) {
        const [startPage, endPage] = paper.page.split(/\s*[-–—]+\s*/);
        lines.push(`SP  - ${startPage}`);
        if (endPage) lines.push(`EP  - ${endPage}`);
      }

      if (paper.doi) lines.push(`DO  - ${cleanDoi(paper.doi)}`);

      lines.push('ER  - '); // end of this reference
      return lines.join('\n');
    })
    .join('\n\n');
}

// ---------- 3. APA 7 (not in the menu yet, kept for later) ----------
export function exportToAPA(papers: Paper[]): string {
  return papers
    .map((paper) => {
      // "Jane Doe" → "Doe, J."
      const formatAuthorAPA = (name: string): string => {
        const parts = name.trim().split(/\s+/);
        if (parts.length === 1) return parts[0];
        const lastName = parts.pop();
        const initials = parts.map((p) => `${p[0].toUpperCase()}.`).join(' ');
        return `${lastName}, ${initials}`;
      };

      let authorText = 'Unknown Author';
      if (paper.authors && paper.authors.length > 0) {
        const apaAuthors = paper.authors.map(formatAuthorAPA);
        if (apaAuthors.length === 1) {
          authorText = apaAuthors[0];
        } else {
          authorText = `${apaAuthors.slice(0, -1).join(', ')}, & ${
            apaAuthors[apaAuthors.length - 1]
          }`;
        }
      }

      const yearText = paper.year ? `(${paper.year})` : '(n.d.)';
      // CHANGED: getTitle() instead of paper.title, which crashed when title was undefined.
      const title = getTitle(paper);
      const titleText = title.endsWith('.') ? title : `${title}.`;

      let journalMeta = '';
      if (paper.journal) journalMeta += ` ${paper.journal}`; // CHANGED: publisher → journal
      if (paper.vol) journalMeta += `, ${paper.vol}`;
      if (paper.no) journalMeta += `(${paper.no})`;
      if (paper.page) journalMeta += `, ${paper.page}`;
      if (journalMeta) journalMeta += '.';

      const doiText = paper.doi ? ` https://doi.org/${cleanDoi(paper.doi)}` : '';

      return `${authorText} ${yearText}. ${titleText}${journalMeta}${doiText}`;
    })
    .join('\n\n');
}

// ---------- 4. One entry point for the hook ----------

// NEW: "Record<CitationFormat, ...>" is an object with exactly one entry per format.
// If you add a format to CitationFormat and forget it here, TypeScript complains.
const FORMAT_DETAILS: Record<
  CitationFormat,
  { build: (papers: Paper[]) => string; extension: string; mimeType: string }
> = {
  bibtex: { build: exportToBibTeX, extension: 'bib', mimeType: 'application/x-bibtex' },
  ris: { build: exportToRIS, extension: 'ris', mimeType: 'application/x-research-info-systems' },
};

// NEW: builds the text for the chosen format and downloads it.
// baseName is the file name without its extension, e.g. "Haematopoiesis".
export function exportCitations(
  papers: Paper[],
  format: CitationFormat,
  baseName: string
): void {
  const { build, extension, mimeType } = FORMAT_DETAILS[format];
  // Swap anything that isn't a letter, number, dash or underscore for "-"
  // so the name is safe on every operating system.
  const safeName = baseName.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'citations';
  downloadCitationFile(build(papers), `${safeName}.${extension}`, mimeType);
}

// ---------- 5. Browser download ----------
// Puts the text into a temporary file in memory, then clicks an invisible link to it.
export function downloadCitationFile(
  content: string,
  filename: string,
  mimeType: string
): void {
  // A Blob is a chunk of file data held in the browser's memory.
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });

  // A temporary address (blob:...) that points at that memory.
  const url = URL.createObjectURL(blob);

  // An <a download="..."> link makes the browser save the file instead of opening it.
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';

  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // CHANGED: free the memory a moment later rather than immediately.
  // Some browsers cancel the download if the address is removed too early.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
