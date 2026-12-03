// app/services/journalAbbreviation.ts
// NEW (v0.2alpha): "Proceedings of the National Academy of Sciences" -> "Proc. Natl. Acad. Sci. U.S.A."
//
// Crossref gives us the FULL journal name (paper.journal). The graph cards are
// small, so they show the standard short form instead. Journals abbreviate by a
// fixed rule set (ISO 4): drop little words like "of" and "the", and shorten
// common words from a shared list ("Journal" -> "J.", "Biology" -> "Biol.").
// This file does the same with the words biology papers use most.
// A word not in the list is left as it is, so an unusual journal still shows
// its real (just longer) name, never a wrong one.

// Whole names whose official short form can't be built word by word.
// Keys are lowercase, so the lookup ignores capitals.
const SPECIAL_TITLES: Record<string, string> = {
  'proceedings of the national academy of sciences': 'Proc. Natl. Acad. Sci. U.S.A.',
  'proceedings of the national academy of sciences of the united states of america':
    'Proc. Natl. Acad. Sci. U.S.A.',
  'plos one': 'PLoS ONE',
};

// Small words that ISO 4 leaves out ("Journal of the ..." -> "J. ...").
// A Set is a list made for fast "is this in it?" checks with .has().
const SKIPPED_WORDS = new Set(['of', 'the', 'and', '&', 'for', 'in', 'on', 'a', 'an']);

// One entry per word: lowercase full word -> its standard abbreviation.
// Record<string, string> = an object whose keys and values are all text.
const WORD_ABBREVIATIONS: Record<string, string> = {
  academy: 'Acad.',
  advances: 'Adv.',
  american: 'Am.',
  analytical: 'Anal.',
  anatomy: 'Anat.',
  annual: 'Annu.',
  applied: 'Appl.',
  archives: 'Arch.',
  biochemical: 'Biochem.',
  biochemistry: 'Biochem.',
  biological: 'Biol.',
  biology: 'Biol.',
  biomedical: 'Biomed.',
  biomolecular: 'Biomol.',
  biophysical: 'Biophys.',
  biotechnology: 'Biotechnol.',
  bulletin: 'Bull.',
  cardiology: 'Cardiol.',
  cellular: 'Cell.',
  chemical: 'Chem.',
  chemistry: 'Chem.',
  clinical: 'Clin.',
  communications: 'Commun.',
  computational: 'Comput.',
  current: 'Curr.',
  development: 'Dev.',
  developmental: 'Dev.',
  disease: 'Dis.',
  diseases: 'Dis.',
  ecology: 'Ecol.',
  embryology: 'Embryol.',
  endocrinology: 'Endocrinol.',
  engineering: 'Eng.',
  environmental: 'Environ.',
  european: 'Eur.',
  evolution: 'Evol.',
  evolutionary: 'Evol.',
  experimental: 'Exp.',
  frontiers: 'Front.',
  genetics: 'Genet.',
  genomics: 'Genom.',
  haematology: 'Haematol.',
  hematology: 'Hematol.',
  immunology: 'Immunol.',
  infectious: 'Infect.',
  international: 'Int.',
  investigation: 'Invest.',
  journal: 'J.',
  letters: 'Lett.',
  materials: 'Mater.',
  mathematical: 'Math.',
  medical: 'Med.',
  medicine: 'Med.',
  microbiology: 'Microbiol.',
  molecular: 'Mol.',
  national: 'Natl.',
  nature: 'Nat.',
  neurology: 'Neurol.',
  neuroscience: 'Neurosci.',
  oncology: 'Oncol.',
  opinion: 'Opin.',
  pathology: 'Pathol.',
  pharmacology: 'Pharmacol.',
  philosophical: 'Philos.',
  physical: 'Phys.',
  physics: 'Phys.',
  physiology: 'Physiol.',
  proceedings: 'Proc.',
  protocols: 'Protoc.',
  quarterly: 'Q.',
  regenerative: 'Regen.',
  reports: 'Rep.',
  research: 'Res.',
  review: 'Rev.',
  reviews: 'Rev.',
  royal: 'R.',
  science: 'Sci.',
  sciences: 'Sci.',
  scientific: 'Sci.',
  society: 'Soc.',
  statistics: 'Stat.',
  structural: 'Struct.',
  systems: 'Syst.',
  therapeutics: 'Ther.',
  therapy: 'Ther.',
  transactions: 'Trans.',
  virology: 'Virol.',
  zoology: 'Zool.',
};

// `journal?: string` = may be missing. Always returns text ('' when unknown),
// so the card can simply check `if (journal)`.
export function abbreviateJournal(journal?: string): string {
  if (!journal) return '';

  const cleaned = journal
    .replace(/&amp;/gi, '&') // Crossref sometimes sends "Genes &amp; Development"
    .replace(/\(.*?\)/g, '') // drop brackets: "Development (Cambridge, England)"
    .split(':')[0] // drop a subtitle after a colon
    .replace(/\s+/g, ' ') // squash double spaces left behind
    .trim();
  if (!cleaned) return '';

  // A known special case wins outright.
  const special = SPECIAL_TITLES[cleaned.toLowerCase()];
  if (special) return special;

  const words = cleaned.split(' ');

  // ISO 4 never shortens a one-word title: "Nature", "Cell", "Blood", "eLife".
  if (words.length === 1) return cleaned;

  return words
    .filter((word) => !SKIPPED_WORDS.has(word.toLowerCase())) // remove "of", "the"...
    .map((word) => WORD_ABBREVIATIONS[word.toLowerCase()] ?? word) // shorten, or keep as-is
    .join(' ');
}
