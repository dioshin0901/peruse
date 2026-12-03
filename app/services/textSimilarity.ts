// app/services/textSimilarity.ts
// NEW (v0.2alpha step 4): how alike two papers' WORDING is.
//
// The method is TF-IDF, a standard technique from text search (no AI):
//
//   1. Split each paper's title + abstract into words ("terms"), and drop
//      words that carry no meaning ("the", "results", "show"...).
//   2. Give every term in a paper a weight:
//        TF  (term frequency):  used often IN THIS PAPER    -> heavier
//        IDF (inverse document frequency): used by FEW papers in the
//            collection -> heavier. A word every paper uses ("cell" in a
//            biology collection) says nothing about which papers belong
//            together, so it ends up almost weightless.
//   3. Compare two papers by how much their weighted words overlap
//      ("cosine similarity"): 1 = the same wording, 0 = no words in common.
//
// It matches WORDS, not meaning: "HSC" and "haematopoietic stem cell" don't
// match each other. But it's fast, free, runs in the browser, and can say
// exactly which words made two papers alike.
//
// NOTE for ES5 (your tsconfig target): Maps are looped with .forEach(),
// never `for...of`, which ES5 doesn't allow on a Map.

// A paper's text, reduced to what this file needs.
export interface TextDoc {
  id: string;
  title: string;
  abstract: string; // '' when there isn't one
}

// One paper's terms and their weights, e.g. Map { "allantois" -> 0.41, ... }.
export type TermVector = Map<string, number>;

// Title words count this many times over: a title is short and chosen with
// care, so each of its words says more about the paper than an abstract word.
const TITLE_WEIGHT = 2;

// Words to ignore: everyday English, plus words almost every scientific
// abstract uses whatever its topic. (IDF would weaken most of these anyway;
// removing them keeps the "similar because of..." hover text meaningful.)
const STOP_WORDS = new Set(
  // everyday English
  (
    'the and for are but not you all any can had her was one our out has him his ' +
    'how its may new now old see two way who did get let put say she too use that ' +
    'with have this will your from they been were said each which their there what ' +
    'when where would make like into time than then them these some could other more ' +
    'very after also only such most both well over between through during before under ' +
    'while about against among within without upon here whether thus however therefore ' +
    'although because since being does doing done often across further many much ' +
    // scientific boilerplate
    'study studies result results show shows shown showed find found finding findings ' +
    'data analysis analyses method methods approach approaches using used based ' +
    'demonstrate demonstrated demonstrates reveal revealed reveals suggest suggests ' +
    'suggested indicate indicates indicated identify identified report reported ' +
    'present presented describe described provide provides provided observed ' +
    'propose proposed investigate investigated examine examined effect effects ' +
    'role roles important novel recent recently previously known level levels ' +
    'increase increased decrease decreased high higher low lower significant ' +
    'significantly potential specific different several various number including ' +
    'model models first three furthermore moreover addition overall together key'
  ).split(' ')
);

// Turns one word into a standard form, so different spellings meet:
//   - British "ae"/"oe" -> "e": "haematopoietic" and "hematopoietic" match,
//     as do "oestrogen" and "estrogen". It's applied to EVERY word in every
//     paper, so a word changed this way still only matches itself.
//   - A plural "s" comes off: "cells" -> "cell", "lineages" -> "lineage".
//     Words ending in "ss", "us", "is" keep theirs ("mass", "locus",
//     "analysis"), since that "s" isn't a plural.
function normaliseWord(word: string): string {
  const unified = word.replace(/ae/g, 'e').replace(/oe/g, 'e');
  if (
    unified.length > 4 &&
    unified.endsWith('s') &&
    !/(ss|us|is)$/.test(unified)
  ) {
    return unified.slice(0, -1);
  }
  return unified;
}

// Text -> list of terms.
//   "Single-cell maps of the mouse allantois" -> ["single", "cell", "map", "mouse", "allantois"]
//   ("of"/"the" are dropped; "maps" loses its plural "s"; "allantois" keeps its "is")
export function tokenize(text: string): string[] {
  const words =
    text
      .toLowerCase()
      // "é" -> "e" + an accent mark, then the accent marks (̀-ͯ) are removed.
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      // Every run of letters/digits is one word; hyphens, brackets etc. split words.
      // match() returns null when nothing matches, hence `?? []`.
      .match(/[a-z0-9]+/g) ?? [];

  return words
    .filter((word) => word.length >= 3) // "of", "in", "a"...
    .filter((word) => !/^\d+$/.test(word)) // pure numbers: years, counts
    .filter((word) => !STOP_WORDS.has(word))
    .map(normaliseWord)
    .filter((word) => !STOP_WORDS.has(word)); // again, e.g. "results" -> "result"
}

/**
 * Build every paper's TF-IDF vector, in one go (IDF needs the whole collection).
 * Each vector is scaled to length 1, so comparing two of them is just
 * "multiply matching weights and add up" (see cosineSimilarity).
 */
export function buildTfIdfVectors(docs: TextDoc[]): Map<string, TermVector> {
  // Step 1: count each paper's terms (title words counted TITLE_WEIGHT times).
  const countsById = new Map<string, Map<string, number>>();
  for (const doc of docs) {
    const counts = new Map<string, number>();
    const add = (term: string, amount: number) =>
      counts.set(term, (counts.get(term) ?? 0) + amount);
    tokenize(doc.title).forEach((term) => add(term, TITLE_WEIGHT));
    tokenize(doc.abstract).forEach((term) => add(term, 1));
    countsById.set(doc.id, counts);
  }

  // Step 2: in how many papers does each term appear? ("document frequency")
  const paperCountByTerm = new Map<string, number>();
  countsById.forEach((counts) => {
    counts.forEach((_count, term) => {
      paperCountByTerm.set(term, (paperCountByTerm.get(term) ?? 0) + 1);
    });
  });

  // Step 3: weight = TF × IDF, then scale the vector to length 1.
  //   TF  = 1 + log(count): a word used 10 times counts more than once,
  //         but not 10 times more (one long-winded abstract shouldn't win).
  //   IDF = log((papers + 1) / papers with this term):
  //         in 1 of 20 papers -> log(21)   = 3.0  (rare: strong evidence)
  //         in all 20 papers  -> log(1.05) = 0.05 (almost weightless)
  //         The "+ 1" keeps tiny collections working: with 2 papers, a word
  //         both use still gets log(1.5) = 0.4 instead of 0.
  const paperTotal = docs.length;
  const vectors = new Map<string, TermVector>();

  countsById.forEach((counts, id) => {
    const vector: TermVector = new Map();
    let sumOfSquares = 0;
    counts.forEach((count, term) => {
      const tf = 1 + Math.log(count);
      const idf = Math.log(
        (paperTotal + 1) / (paperCountByTerm.get(term) ?? 1)
      );
      const weight = tf * idf;
      vector.set(term, weight);
      sumOfSquares += weight * weight;
    });

    // Length 1: divide every weight by the vector's length (Pythagoras: the
    // square root of the sum of squares). `|| 1` avoids dividing by 0 for a
    // paper with no usable words.
    const length = Math.sqrt(sumOfSquares) || 1;
    vector.forEach((weight, term) => vector.set(term, weight / length));
    vectors.set(id, vector);
  });

  return vectors;
}

/**
 * How alike two vectors are, from 0 (no shared terms) to 1 (identical).
 * Both have length 1, so this is just: for each term in both, multiply the
 * two weights, and add it all up.
 */
export function cosineSimilarity(a: TermVector, b: TermVector): number {
  // Walk the smaller one and look terms up in the other (fewer steps).
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  let total = 0;
  smaller.forEach((weight, term) => {
    const other = larger.get(term);
    if (other !== undefined) total += weight * other;
  });
  return total;
}

/**
 * The terms that did the most to make two papers alike, strongest first:
 * used for the "...because of these words" hover text.
 */
export function topSharedTerms(
  a: TermVector,
  b: TermVector,
  howMany: number
): string[] {
  const shared: { term: string; contribution: number }[] = [];
  a.forEach((weight, term) => {
    const other = b.get(term);
    if (other !== undefined)
      shared.push({ term, contribution: weight * other });
  });
  return shared
    .sort((x, y) => y.contribution - x.contribution) // biggest first
    .slice(0, howMany)
    .map((item) => item.term);
}
