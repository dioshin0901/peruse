import { Paper } from '../types/paper';
import { normalizeDoi } from './doi';
import { abbreviateJournal } from './journalAbbreviation';
// NEW (step 4): wording comparison (TF-IDF).
import { buildTfIdfVectors, cosineSimilarity, topSharedTerms } from './textSimilarity';

// ---------- Types ----------

// One card on the graph.
export interface GraphNode {
  id: string; // = paper.id
  label: string; // full title, shown in the tooltip on hover
  title: string; // line 1 of the card (the canvas cuts it to 2 lines)
  authorYear: string; // line 2, e.g. "Smith, et al. (2021)"
  journal: string; // line 3, e.g. "Nat. Commun." ('' when unknown)
}

// Every KIND of connection the graph can show. Later steps add more words here.
// A union type means a LinkKind can only ever be one of the words listed.
// CHANGED (step 2): + 'sharedRefs'.
// CHANGED (step 4): + 'similarText' (replaces step 3's 'sharedTopics').
export type LinkKind = 'citation' | 'sharedRefs' | 'similarText';

// NEW: what each kind of link MEANS (how it looks lives in ConnectionsGraph).
export interface LinkKindInfo {
  label: string; // the name in the graph's legend
  directed: boolean; // true = arrow (A leads to B); false = plain line (A and B are alike)
}

// NEW: one entry per LinkKind. Record<LinkKind, ...> makes TypeScript check
// there's an entry for EVERY kind: add 'sharedRefs' to LinkKind above and
// forget it here, and this line turns red until you add it.
export const LINK_KINDS: Record<LinkKind, LinkKindInfo> = {
  citation: { label: 'Citations', directed: true },
  // NEW (step 2): no arrow, because "A and B cite the same work" has no direction.
  sharedRefs: { label: 'Shared references', directed: false },
  // NEW (step 4): no arrow either: "A and B are written about the same things".
  similarText: { label: 'Similar wording', directed: false },
};

// NEW (step 5): ONE piece of evidence that two papers are related: a
// citation, shared references, or similar wording. (Until step 5 each of
// these was its own line on the graph; now they're the ingredients of one.)
export interface LinkEvidence {
  kind: LinkKind;
  // The two papers. Only directed kinds care which is which:
  // for a citation, from = the CITING paper, to = the paper it cites, and
  // the arrow points from -> to ("A cites B" reads A -> B).
  // CHANGED (step 6): flipped back (step 1 had from = the cited paper).
  from: string;
  to: string;
  weight: number; // strength from 0 (barely) to 1 (as strong as it gets)
  reason: string; // one line of the hover text
}

// One connection between two papers: ONE line on the graph.
// CHANGED (step 5): a pair of papers now has a single link carrying every
// piece of evidence for it, instead of one link per kind side by side
// (which is why the "lanes" from step 2 are gone).
export interface GraphLink {
  // The pair's ids in a fixed order (alphabetical), so A-B and B-A are the
  // same link. Which way a citation points is in its evidence (from/to).
  // NOTE: these start as paper ids, but once the graph starts moving, the
  // library REPLACES them with the node objects themselves. ConnectionsGraph
  // and graphForces use a small helper (idOf) that copes with both.
  source: string;
  target: string;
  evidence: LinkEvidence[]; // NEW: every reason these two are linked
  // CHANGED: the strength of ALL the evidence combined (see combineWeights).
  // The drawing recombines only the kinds you've left ticked in the legend.
  weight: number;
  // NEW (step 6): how hard this line PULLS its two cards together when the
  // graph lays itself out. Only citations count (1 if either paper cites the
  // other, else 0), so citations alone give the graph its shape. Lines with
  // only shared references or similar wording are "loose": they pull with
  // 0, and simply stretch between wherever their cards end up.
  layoutWeight: number;
}

export interface GraphData {
  nodes: GraphNode[];
  links: GraphLink[];
}

// ---------- Card text ----------

// ["Jane Smith", "Raj Patel"] -> "Smith, et al."   ["Jane Smith"] -> "Smith"
function formatFirstAuthor(authors?: string[]): string {
  if (!authors || authors.length === 0) return ''; // no author data at all

  const firstAuthor = authors[0].trim(); // e.g. "Jane Smith"
  // Crossref gave us "Given Family" joined together, so the surname is the last word.
  // split(/\s+/) cuts on any run of spaces; .pop() takes the last piece.
  const surname = firstAuthor.split(/\s+/).pop() ?? firstAuthor;

  // More than one author -> add ", et al."
  return authors.length > 1 ? `${surname}, et al.` : surname;
}

// Line 2 of the card.  "Smith, et al. (2021)", "Smith (2021)",
// "Smith, et al." (no year known), "Unknown authors (2021)".
function formatAuthorYear(paper: Paper): string {
  const author = formatFirstAuthor(paper.authors) || 'Unknown authors';

  // paper.year is "2021"; older rows may only have publishedDate ("2021-03-12"),
  // whose first 4 characters are the year. `?.` = "only if it exists".
  const year = paper.year || paper.publishedDate?.slice(0, 4);

  return year ? `${author} (${year})` : author;
}

// ---------- Nodes ----------

// MOVED into its own function (was inside buildCitationGraph).
// Every paper becomes a node, even ones with no connections.
function buildPaperNodes(papers: Paper[]): GraphNode[] {
  return papers.map((paper) => {
    // `||` (not `??`) so an EMPTY title also falls back to the file name.
    const title = paper.title || paper.fileName.replace(/\.pdf$/i, '');
    return {
      id: paper.id,
      label: title,
      title,
      authorYear: formatAuthorYear(paper),
      journal: abbreviateJournal(paper.journal),
    };
  });
}

// ---------- Links, one function per kind ----------
// Each builder gets the papers (and the finished nodes, for wording the
// reasons) and returns its own list of links. Later steps add
// buildSharedReferenceLinks, buildSharedAuthorLinks... next to this one.

// MOVED out of buildCitationGraph. Same logic as before, plus kind/weight/reason.
// CHANGED (step 5): returns evidence (from/to), not finished links.
function buildCitationLinks(papers: Paper[], nodeById: Map<string, GraphNode>): LinkEvidence[] {
  // Lookup table: DOI -> paper id, so "who has this DOI?" is instant.
  const idByDoi = new Map<string, string>();
  for (const paper of papers) {
    const doi = normalizeDoi(paper.doi);
    if (doi) idByDoi.set(doi, paper.id);
  }

  const links: LinkEvidence[] = [];
  const seen = new Set<string>(); // guards against the same arrow being added twice

  for (const paper of papers) {
    for (const refDoi of paper.references ?? []) {
      const citedId = idByDoi.get(refDoi); // is the cited paper in this collection?
      if (!citedId || citedId === paper.id) continue; // not here, or a self-citation

      // CHANGED (step 6): the arrow starts at the CITING paper and points to
      // the paper it cites (flipped back from step 1's "direction of research").
      const key = `${paper.id}->${citedId}`;
      if (seen.has(key)) continue;
      seen.add(key);

      links.push({
        kind: 'citation',
        from: paper.id, // the citing paper: the arrow starts here...
        to: citedId, // ...and points to the paper it cites
        // A citation is a definite link (it's there or it isn't), so always
        // full strength. Later kinds (shared references...) are graded.
        weight: 1,
        // e.g. "Göttgens (2015) is cited by Pijuan-Sala, et al. (2019)".
        // `?.` = if a node is missing for some reason, don't crash, and
        // `??` then falls back to plain words.
        reason: `${nodeById.get(citedId)?.authorYear ?? 'A paper'} is cited by ${
          nodeById.get(paper.id)?.authorYear ?? 'a later paper'
        }`,
      });
    }
  }

  return links;
}

// NEW (step 2): "bibliographic coupling". Two papers are linked when their
// reference lists overlap, even if neither cites the other: they're building
// on the same earlier work, so they're probably about the same question.

// A pair needs at least this many references in common. One shared reference
// is usually a widely used methods paper (a sequencing tool, a stats package),
// which says little about the papers' topics.
const MIN_SHARED_REFERENCES = 2;

function buildSharedReferenceLinks(
  papers: Paper[],
  nodeById: Map<string, GraphNode>
): LinkEvidence[] {
  // Each paper's reference DOIs twice over:
  //   list - an array, to loop through (your tsconfig targets ES5, where
  //          looping straight over a Set isn't allowed)
  //   set  - a Set, for instant "is this DOI in it?" checks with .has()
  // Array.from(new Set(...)) also removes any DOI listed twice.
  // Papers with no references are dropped: they can't share anything.
  const withRefs = papers
    .map((paper) => {
      const list = Array.from(new Set(paper.references ?? []));
      return { id: paper.id, list, set: new Set(list) };
    })
    .filter((paper) => paper.list.length > 0);

  // Every pair that shares enough, with its raw numbers.
  const pairs: { a: string; b: string; shared: number; score: number }[] = [];

  // Every pair once: j starts after i, so A-B is checked but not B-A again.
  for (let i = 0; i < withRefs.length; i++) {
    for (let j = i + 1; j < withRefs.length; j++) {
      const a = withRefs[i];
      const b = withRefs[j];

      // Walk the SHORTER list and look each DOI up in the other's Set
      // (fewer steps for the same answer).
      const [shorter, longer] = a.list.length <= b.list.length ? [a, b] : [b, a];
      let shared = 0;
      for (const doi of shorter.list) {
        if (longer.set.has(doi)) shared++;
      }
      if (shared < MIN_SHARED_REFERENCES) continue;

      // How big the overlap is FOR THESE TWO LISTS. 5 shared out of two
      // 10-item lists is a lot; 5 out of two 200-item lists is little.
      // shared / √(sizeA × sizeB) is the standard measure for this
      // ("Salton's cosine"): 1 = identical lists, near 0 = barely overlapping.
      const score = shared / Math.sqrt(a.list.length * b.list.length);
      pairs.push({ a: a.id, b: b.id, shared, score });
    }
  }

  if (pairs.length === 0) return [];

  // Real scores are small (two papers sharing a tenth of their references is
  // already a close pair), so the lines would all look equally faint.
  // Dividing by the collection's best score makes the closest pair weight 1
  // and everything else relative to it, so the weights mean "how close,
  // compared with the other papers in this collection".
  // Math.max(...list) = the largest number in the list.
  const bestScore = Math.max(...pairs.map((pair) => pair.score));

  return pairs.map((pair) => {
    const nameA = nodeById.get(pair.a)?.authorYear ?? 'One paper';
    const nameB = nodeById.get(pair.b)?.authorYear ?? 'another';
    return {
      kind: 'sharedRefs',
      from: pair.a, // (no direction: the order doesn't matter)
      to: pair.b,
      weight: pair.score / bestScore,
      // e.g. "Göttgens (2015) and Pijuan-Sala, et al. (2019) share 6 references"
      reason: `${nameA} and ${nameB} share ${pair.shared} references`,
    };
  });
}

// NEW (step 4): two papers are linked when their titles and abstracts use
// the same distinctive words. (Replaces step 3's shared OpenAlex topics,
// which were too coarse: most papers had one confident topic, so few pairs
// ever matched.) The maths lives in textSimilarity.ts.

// Below this similarity (0 to 1) two papers aren't linked at all: they share
// only a word or two by chance.
const MIN_SIMILARITY = 0.05;

// Each paper keeps links to at most this many most-similar papers. Almost
// every pair of biology papers shares SOME wording, so without a cap every
// card would be tied to every other.
const TOP_NEIGHBOURS = 3;

// How many shared words the hover text names.
const REASON_TERMS = 4;

function buildSimilarTextLinks(
  papers: Paper[],
  nodeById: Map<string, GraphNode>
): LinkEvidence[] {
  // Each paper's text. The node's title already falls back to the file name;
  // the abstract may be missing (undefined) or "none found" (''), both = ''.
  const docs = papers.map((paper) => ({
    id: paper.id,
    title: nodeById.get(paper.id)?.title ?? '',
    abstract: paper.abstract ?? '',
  }));
  const vectors = buildTfIdfVectors(docs);

  // Every pair's similarity, if it's above the minimum.
  const pairs: { a: string; b: string; similarity: number }[] = [];
  for (let i = 0; i < docs.length; i++) {
    for (let j = i + 1; j < docs.length; j++) {
      const vectorA = vectors.get(docs[i].id);
      const vectorB = vectors.get(docs[j].id);
      if (!vectorA || !vectorB) continue;
      const similarity = cosineSimilarity(vectorA, vectorB);
      if (similarity >= MIN_SIMILARITY) {
        pairs.push({ a: docs[i].id, b: docs[j].id, similarity });
      }
    }
  }
  if (pairs.length === 0) return [];

  // Keep a pair only if it's among the TOP_NEIGHBOURS most similar for at
  // least ONE of its two papers. ("Either", not "both": a paper on its own
  // little topic still gets linked to its closest neighbours.)
  //   1. sort all pairs, most similar first
  //   2. walk down the list, counting how many links each paper has kept
  const sorted = pairs.slice().sort((x, y) => y.similarity - x.similarity);
  const keptCount = new Map<string, number>();
  const kept: typeof pairs = []; // `typeof pairs` = "the same type as pairs"
  for (const pair of sorted) {
    const countA = keptCount.get(pair.a) ?? 0;
    const countB = keptCount.get(pair.b) ?? 0;
    if (countA >= TOP_NEIGHBOURS && countB >= TOP_NEIGHBOURS) continue;
    kept.push(pair);
    keptCount.set(pair.a, countA + 1);
    keptCount.set(pair.b, countB + 1);
  }

  // CHANGED: weights SPREAD over the links being shown, so their lines fade
  // visibly from weakest to strongest.
  //
  // Before, weight = similarity / best (like shared references). But kept
  // links are often close together (e.g. 22%, 25%, 27%), which gave weights
  // of 0.81, 0.93 and 1.00: opacities a few percent apart, so every line
  // looked the same.
  //
  // Now the weakest kept link gets WEAKEST_WEIGHT and the strongest gets 1,
  // with the rest in proportion between them ("min-max scaling"):
  //     weight = WEAKEST + (1 - WEAKEST) × (similarity - lowest) / (highest - lowest)
  // So the line opacity shows how a pair ranks AMONG THIS COLLECTION'S
  // links; the exact similarity is still in the hover text.
  //
  // WEAKEST_WEIGHT is 0.25, the strength slider's starting value, so by
  // default every kept link is still shown (the slider keeps weight >= 0.25),
  // and sliding right hides the weakest first.
  const WEAKEST_WEIGHT = 0.25;
  // `kept` was filled from `sorted`, so it's in order: strongest first, weakest last.
  const highest = kept[0].similarity;
  const lowest = kept[kept.length - 1].similarity;
  const range = highest - lowest; // 0 when every kept link is equally similar

  return kept.map((pair) => {
    const nameA = nodeById.get(pair.a)?.authorYear ?? 'One paper';
    const nameB = nodeById.get(pair.b)?.authorYear ?? 'another';
    // `as Map<...>`: .get() might return undefined as far as TypeScript knows,
    // but both vectors exist, since the pair was made from them above.
    const words = topSharedTerms(
      vectors.get(pair.a) as Map<string, number>,
      vectors.get(pair.b) as Map<string, number>,
      REASON_TERMS
    );
    return {
      kind: 'similarText',
      from: pair.a, // (no direction: the order doesn't matter)
      to: pair.b,
      // A single link, or all equally similar (range 0): nothing to rank,
      // so full strength (and no dividing by 0).
      weight:
        range > 0
          ? WEAKEST_WEIGHT + (1 - WEAKEST_WEIGHT) * ((pair.similarity - lowest) / range)
          : 1,
      // e.g. "Smith (2019) and Jones (2021) use similar wording (32%): allantois, endothelial, ..."
      reason: `${nameA} and ${nameB} use similar wording (${Math.round(
        pair.similarity * 100
      )}%): ${words.join(', ')}`,
    };
  });
}

// ---------- Merging evidence into links ----------

// NEW (step 5): how strong several pieces of evidence are TOGETHER.
// The "noisy-OR" rule: think of each weight as a chance that the two papers
// really are related. The combined score is the chance that AT LEAST ONE
// piece of evidence is right:
//     combined = 1 - (1 - w1) × (1 - w2) × (1 - w3)
//   - one strong piece is enough:    a citation (1) -> 1
//   - weak pieces add up:            0.5 and 0.5    -> 0.75
//   - it can never go above 1, and no evidence at all -> 0
// Exported because ConnectionsGraph recombines only the ticked kinds.
export function combineWeights(evidence: LinkEvidence[]): number {
  let allWrong = 1; // the chance that EVERY piece is wrong
  for (const item of evidence) allWrong *= 1 - item.weight;
  return 1 - allWrong;
}

// NEW (step 5, replaces step 2's assignLanes): every piece of evidence about
// the same two papers goes onto ONE link.
function mergeEvidence(evidence: LinkEvidence[]): GraphLink[] {
  const linkByPair = new Map<string, GraphLink>();

  for (const item of evidence) {
    // The pair's ids in alphabetical order, so A-B and B-A find the same link
    // (a citation each way still counts as one pair).
    const [first, second] = [item.from, item.to].sort();
    const key = `${first}|${second}`;

    let link = linkByPair.get(key);
    if (!link) {
      link = { source: first, target: second, evidence: [], weight: 0, layoutWeight: 0 };
      linkByPair.set(key, link);
    }
    link.evidence.push(item);
  }

  // Map -> array, and each link's combined strength.
  // (Map.forEach, not for...of, for your ES5 target.)
  const links: GraphLink[] = [];
  linkByPair.forEach((link) => {
    link.weight = combineWeights(link.evidence);
    // NEW (step 6): only the directed evidence (citations) shapes the layout.
    link.layoutWeight = combineWeights(
      link.evidence.filter((item) => LINK_KINDS[item.kind].directed)
    );
    links.push(link);
  });
  return links;
}

// ---------- Putting it together ----------

// RENAMED: buildConnectionsGraph (was buildCitationGraph), now that it
// gathers every kind of link, not only citations. Matches the file name.
export function buildConnectionsGraph(papers: Paper[]): GraphData {
  const nodes = buildPaperNodes(papers);

  // Lookup table: paper id -> its node, so builders can word their reasons.
  // new Map(list of [key, value] pairs) builds the table in one go.
  const nodeById = new Map(nodes.map((node) => [node.id, node]));

  // Every kind's evidence in one list. `...` spreads each builder's list
  // into it, so the next kind is one more line here.
  const evidence: LinkEvidence[] = [
    ...buildCitationLinks(papers, nodeById),
    ...buildSharedReferenceLinks(papers, nodeById), // step 2
    ...buildSimilarTextLinks(papers, nodeById), // step 4
  ];

  // CHANGED (step 5): one link per pair of papers (was one per kind, in lanes).
  return { nodes, links: mergeEvidence(evidence) };
}
