// app/services/reading/jatsToReading.ts
// Turns a paper's full-text XML into a ReadingDocument.
//
// Europe PMC, PubMed Central and bioRxiv all publish full text in the same
// format, JATS XML, so this one converter serves both online routes.
// Unlike a PDF, JATS already knows the structure. A (shortened) example:
//
//   <article>
//     <front><article-meta>
//       <abstract><p>Plant-parasitic nematodes constrain…</p></abstract>
//     </article-meta></front>
//     <body>
//       <sec><title>Results</title>
//         <sec><title>Targeted transcriptomics…</title>
//           <p>Gland cells were extracted… (<xref ref-type="fig" rid="ppat.1012395.g001">Fig 1A</xref>)…</p>
//           <fig id="ppat.1012395.g001">…caption…</fig>
//         </sec>
//       </sec>
//     </body>
//     <back><ref-list>…references…</ref-list></back>
//   </article>
//
// So there's no guessing: <sec> is a section, <title> its heading, <p> a
// paragraph, and <xref> a link to a figure, table or reference.
// Step 3 does the text. Figures and tables (the <fig> and <table-wrap>
// elements) are skipped here and collected in Step 4.

import {
  READING_DOC_VERSION,
  ReadyReadingDocument,
  ReadingSource,
  Paragraph,
  Section,
  Span,
  Figure, // NEW (Step 4)
  Table, // NEW (Step 4)
} from '../../types/readingDocument';
import { toSuperscript } from './textUtils';

// Elements whose contents are never body text. Figures, tables and supplementary
// files can sit INSIDE a <p> in JATS, so they must be skipped wherever they appear.
const SKIP_ELEMENTS = new Set([
  'fig',
  'fig-group',
  'table-wrap',
  'table-wrap-group',
  'supplementary-material',
  'fn', // footnotes
  'disp-formula', // displayed equations: their MathML text reads as nonsense
]);

// Section headings we leave out, as in the PDF route.
const SKIP_TITLE =
  /^(acknowledge?ments?|author contributions|competing (financial )?interests|declaration of interests|conflicts? of interest|funding( information)?|data availability( statement)?|code availability|data,? materials,? and software availability|supplementary (information|materials?|data)|supporting information|additional information|abbreviations)$/i;

// Things every part of the conversion shares: id counters.
interface Counters {
  paragraph: number;
  section: number;
}

// ==========================================================================
// SMALL HELPERS
// ==========================================================================

// The child ELEMENTS of a node (not text), as a normal array.
// `localName` is the tag name without any "prefix:" (e.g. "mml:math" → "math").
function childElements(el: Element): Element[] {
  return Array.from(el.children);
}

// The first child element with this tag name, or undefined.
function child(el: Element, name: string): Element | undefined {
  return childElements(el).find((c) => c.localName === name);
}

// Tidy text: runs of spaces and line breaks → one space.
function tidy(text: string): string {
  return text.replace(/\s+/g, ' ');
}

// A section heading as plain text, without numbering ("2.1 Mice" → "Mice").
function titleText(sec: Element): string {
  const title = child(sec, 'title');
  if (!title) return '';
  return tidy(title.textContent ?? '')
    .replace(/^(\d+(\.\d+)*\.?)\s+/, '')
    .replace(/[.:]$/, '')
    .trim();
}

// ==========================================================================
// PARAGRAPHS → SPANS
// ==========================================================================

// "Fig. 2B" → "B", "Figure 3" → undefined.
function panelLetter(text: string): string | undefined {
  return text.match(/\d+\s*([A-Za-z])\b/)?.[1];
}

/**
 * Turns one <p> into a Paragraph.
 * We walk through everything inside it, in order, building a list of spans:
 *   plain text                        → a 'text' span
 *   <xref ref-type="fig" rid="f2">    → a 'figureRef' span pointing at "f2"
 *   <xref ref-type="table" …>         → a 'tableRef' span
 *   <xref ref-type="bibr" …>          → a 'citation' span
 *   <italic>, <bold>, <sup>…          → we go inside and keep their text
 *   <fig>, <table-wrap>…              → skipped entirely
 */
function readParagraph(p: Element, counters: Counters): Paragraph | null {
  const spans: Span[] = [];

  // Adds text to the span list, joining it onto the last span when that's plain text too.
  const addText = (text: string) => {
    if (!text) return;
    const last = spans[spans.length - 1];
    if (last && last.kind === 'text') last.text += text;
    else spans.push({ text, kind: 'text' });
  };

  // A "recursive" function: it calls itself for elements inside elements.
  // inSup = true when we're inside <sup>, where citation numbers become superscripts
  // ("mice²²,²³"), matching what the PDF route produces.
  const walk = (node: Node, inSup: boolean) => {
    // A text node (nodeType 3 = text in the DOM standard).
    if (node.nodeType === 3) {
      const text = tidy(node.textContent ?? '');
      addText(inSup ? toSuperscript(text) : text);
      return;
    }
    if (node.nodeType !== 1) return; // not an element either (e.g. a comment)

    const el = node as Element; // "as Element": we've just checked it is one
    const name = el.localName;
    if (SKIP_ELEMENTS.has(name)) return;

    if (name === 'xref') {
      const text = tidy(el.textContent ?? '');
      const target = el.getAttribute('rid') ?? undefined;
      const type = el.getAttribute('ref-type');
      if (type === 'fig') {
        spans.push({
          text,
          kind: 'figureRef',
          target,
          panel: panelLetter(text),
        });
      } else if (type === 'table') {
        spans.push({ text, kind: 'tableRef', target });
      } else if (type === 'bibr') {
        spans.push({
          text: inSup ? toSuperscript(text) : text,
          kind: 'citation',
          target,
        });
      } else {
        addText(text); // other links (supplementary figures, equations…) stay plain text
      }
      return;
    }

    // Any other element: go inside it.
    const nowInSup = inSup || name === 'sup';
    el.childNodes.forEach((c) => walk(c, nowInSup));
  };

  p.childNodes.forEach((c) => walk(c, false));

  // Where a figure was cut out of a paragraph, the spaces on both sides of it
  // meet ("[3].  The text"): squeeze them back to one.
  spans.forEach((s) => (s.text = s.text.replace(/ {2,}/g, ' ')));

  // Trim spaces at the very start and end of the paragraph.
  if (spans.length > 0) {
    spans[0].text = spans[0].text.trimStart();
    spans[spans.length - 1].text = spans[spans.length - 1].text.trimEnd();
  }
  const nonEmpty = spans.filter((s) => s.text !== '');
  if (nonEmpty.length === 0) return null;

  return { id: `p${++counters.paragraph}`, spans: nonEmpty };
}

// Collects a section's own paragraphs: its <p> children, plus the paragraphs
// inside lists (<list><list-item><p>), which become one paragraph per item.
function readParagraphs(container: Element, counters: Counters): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  for (const el of childElements(container)) {
    if (el.localName === 'p') {
      const p = readParagraph(el, counters);
      if (p) paragraphs.push(p);
    } else if (el.localName === 'list') {
      el.querySelectorAll('list-item > p').forEach((itemP) => {
        const p = readParagraph(itemP, counters);
        if (p) {
          p.spans.unshift({ text: '• ', kind: 'text' }); // show it as a bullet, as in the PDF route
          paragraphs.push(p);
        }
      });
    }
  }
  return paragraphs;
}

// ==========================================================================
// SECTIONS
// ==========================================================================

// Reads one <sec> and, through itself, every <sec> inside it.
// Returns null for sections we leave out (acknowledgements, supplementary…).
function readSection(
  sec: Element,
  level: number,
  counters: Counters
): Section | null {
  const heading = titleText(sec);
  const secType = sec.getAttribute('sec-type') ?? '';
  if (
    SKIP_TITLE.test(heading) ||
    /supplementary|data-availability/i.test(secType)
  )
    return null;

  const section: Section = {
    id: `s${++counters.section}`,
    heading,
    level,
    paragraphs: readParagraphs(sec, counters),
    subsections: [],
  };

  // Sub-sections: the same function again, one level deeper.
  for (const el of childElements(sec)) {
    if (el.localName !== 'sec') continue;
    const sub = readSection(el, level + 1, counters);
    if (sub) section.subsections.push(sub);
  }

  // A section with no text anywhere inside it isn't worth showing.
  const isEmpty =
    section.paragraphs.length === 0 && section.subsections.length === 0;
  return isEmpty ? null : section;
}

// ==========================================================================
// NEW (Step 4): FIGURES AND TABLES
// ==========================================================================

// The xlink namespace: graphics name their file in an "xlink:href" attribute.
const XLINK = 'http://www.w3.org/1999/xlink';

// A caption's text: its <title> (if any) then its paragraphs, as one string.
function captionText(el: Element): string {
  const caption = child(el, 'caption');
  if (!caption) return '';
  // Each part (title, paragraphs) separately, joined with a space; otherwise
  // "Gland cells." and "(A) Schematic…" would run together.
  return childElements(caption)
    .map((part) => tidy(part.textContent ?? '').trim())
    .filter((t) => t !== '')
    .join(' ');
}

// The text of an element's <label> ("Figure 2"), or a fallback.
function labelText(el: Element, fallback: string): string {
  const label = child(el, 'label');
  const text = label ? tidy(label.textContent ?? '').trim() : '';
  return text.replace(/[.:|]$/, '') || fallback;
}

// Is this element inside supplementary material? (Those figures are files to
// download, not figures in the paper.)
function inSupplement(el: Element): boolean {
  return el.closest('supplementary-material') !== null;
}

/**
 * Every <fig> and <table-wrap> in the XML.
 * imageUrl turns a graphic's file name ("ppat.1012395.g001") into a web
 * address, when the source has a known address for it (Europe PMC). Without
 * it, figures get no image here and are cropped from your PDF instead.
 */
function readFiguresAndTables(
  doc: Document,
  imageUrl?: (href: string) => string
): { figures: Figure[]; tables: Table[] } {
  const figures: Figure[] = [];
  Array.from(doc.getElementsByTagName('fig')).forEach((fig, i) => {
    if (inSupplement(fig)) return;
    const graphic = fig.getElementsByTagName('graphic')[0];
    // getAttributeNS reads a namespaced attribute; the plain name is a fallback.
    const href =
      graphic?.getAttributeNS(XLINK, 'href') ??
      graphic?.getAttribute('xlink:href');
    figures.push({
      id: fig.getAttribute('id') ?? `fig${i + 1}`, // the XML's id: the "Fig. 2" links point at it
      label: labelText(fig, `Figure ${i + 1}`),
      caption: captionText(fig),
      graphic: href ?? undefined,
      image: href && imageUrl ? imageUrl(href) : undefined,
    });
  });

  const tables: Table[] = [];
  Array.from(doc.getElementsByTagName('table-wrap')).forEach((wrap, i) => {
    if (inSupplement(wrap)) return;
    // Rows: every <tr>, each turned into a list of its cells' text.
    const rows = Array.from(wrap.getElementsByTagName('tr')).map((tr) =>
      Array.from(tr.children)
        .filter((cell) => cell.localName === 'td' || cell.localName === 'th')
        .map((cell) => tidy(cell.textContent ?? '').trim())
    );
    tables.push({
      id: wrap.getAttribute('id') ?? `tab${i + 1}`,
      label: labelText(wrap, `Table ${i + 1}`),
      caption: captionText(wrap),
      rows: rows.length > 0 ? rows : undefined, // some tables are only a picture
    });
  });

  return { figures, tables };
}

// ==========================================================================
// THE ONE EXPORTED FUNCTION
// ==========================================================================

/**
 * Convert JATS XML (as text) into a ReadingDocument.
 * Returns null if the XML has no body text (some records only hold the
 * abstract), so the caller can try the next route instead.
 * Throws if the XML can't be read at all.
 *
 * @param xml      - the full-text XML, as a string
 * @param source   - where it came from, shown in the reading view's banner
 * @param sourceId - the PMCID or bioRxiv version, saved for rebuilding later
 * @param imageUrl - NEW (Step 4), optional: turns a figure's file name into a web address
 */
export function jatsToReading(
  xml: string,
  source: ReadingSource,
  sourceId?: string,
  imageUrl?: (href: string) => string
): ReadyReadingDocument | null {
  // DOMParser is built into the browser: it turns XML text into a tree of elements.
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('The full-text XML could not be read.');
  }

  const counters: Counters = { paragraph: 0, section: 0 };

  // ---------- Abstract ----------
  // A paper can have several <abstract>s: the real one has no abstract-type;
  // others are labelled (graphical, teaser, PNAS "significance", eLife's
  // "executive-summary" digest…). Use the unlabelled one, or else the first.
  const abstracts = Array.from(doc.getElementsByTagName('abstract'));
  const mainAbstract =
    abstracts.find((a) => !a.hasAttribute('abstract-type')) ?? abstracts[0];
  const abstract: Paragraph[] = [];
  mainAbstract?.querySelectorAll('p').forEach((p) => {
    const paragraph = readParagraph(p, counters);
    if (paragraph) abstract.push(paragraph);
  });

  // ---------- Body ----------
  const body = doc.getElementsByTagName('body')[0];
  if (!body) return null; // no full text in this record

  const sections: Section[] = [];

  // Paragraphs placed straight in <body>, before any <sec>, are unheaded
  // text: usually the introduction (PNAS, Nature).
  const loose = readParagraphs(body, counters);
  if (loose.length > 0) {
    sections.push({
      id: `s${++counters.section}`,
      heading: '',
      level: 1,
      paragraphs: loose,
      subsections: [],
    });
  }

  for (const el of childElements(body)) {
    if (el.localName !== 'sec') continue;
    const section = readSection(el, 1, counters);
    if (section) sections.push(section);
  }

  // Some journals put Methods in <back> instead of <body>.
  const back = doc.getElementsByTagName('back')[0];
  if (back) {
    for (const el of childElements(back)) {
      if (el.localName === 'sec' && /method/i.test(titleText(el))) {
        const section = readSection(el, 1, counters);
        if (section) sections.push(section);
      }
    }
  }

  if (sections.length === 0) return null;

  // Unheaded text before a "Results" section is the introduction, as in the PDF route.
  const first = sections[0];
  if (
    first.heading === '' &&
    sections.some((s) => /^results/i.test(s.heading))
  ) {
    first.heading = 'Introduction';
  }

  return {
    version: READING_DOC_VERSION,
    status: 'ready',
    source,
    sourceId,
    createdAt: Date.now(),
    abstract,
    sections,
    ...readFiguresAndTables(doc, imageUrl), // NEW (Step 4): adds `figures` and `tables`
  };
}
