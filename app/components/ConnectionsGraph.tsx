'use client';

import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Network } from 'lucide-react';
import { Paper } from '../types/paper';
import {
  buildConnectionsGraph, // RENAMED (was buildCitationGraph)
  combineWeights, // NEW (step 5)
  GraphLink, // NEW
  GraphNode,
  LINK_KINDS, // NEW
  LinkEvidence, // NEW (step 5)
  LinkKind, // NEW
} from '../services/buildConnectionsGraph';
import { idOf } from '../services/graphForces'; // MOVED there (step 2)
import { countPill, noticeInfo, popover, sectionLabel } from '../styles/ui';

// The graph library touches `window`, which doesn't exist while Next.js
// pre-renders on the server. dynamic + ssr:false loads it in the browser only.
// CHANGED (v0.2alpha): loads our wrapper (ForceGraphCanvas) instead of the
// library itself, because the wrapper needs a ref to set up the forces, and
// refs don't pass through dynamic(). See ForceGraphCanvas.tsx.
const ForceGraphCanvas = dynamic(() => import('./ForceGraphCanvas'), {
  ssr: false,
});

// The graph draws on a <canvas>, which can't use Tailwind classes, so it needs
// real colour codes. They're the SAME hex codes as tailwind.config.ts.
// CHANGED: card colours replace the old dot colours.
const GRAPH_COLORS = {
  connectedBorder: '#1F5F46', // accent-700: papers with at least one citation link
  isolatedBorder: '#CBD5E1', // neutral-300: papers with no links
  connectedFill: '#FFFFFF', // white card
  isolatedFill: '#F8FAFC', // neutral-50: a faint grey, so linked papers stand out
  title: '#0F172A', // neutral-900
  authors: '#475569', // neutral-600
  journal: '#64748B', // neutral-500
  // (link colours: see LINE and MARKER_COLORS below)
};

// CHANGED (step 5): ONE look for every line, so the graph reads at a glance.
// Before, each kind had its own colour, dashes and thickness, and a pair of
// papers could have three lines side by side. Now each pair has ONE line:
//   - one colour and one thickness for every line
//   - DARKNESS shows strength: faint = weak, dark = strong
//   - an arrowhead only where one paper cites the other
// and the kinds of evidence are shown by small coloured MARKERS on the line
// (see MARKER_COLORS), the only colour on the links.
const LINE = {
  color: '#475569', // neutral-600 (slate)
  width: 2, // screen pixels, the same for every line
  opacity: [0.2, 0.9] as [number, number], // weakest -> strongest
  arrowLength: 7, // graph units, so arrowheads scale with the cards
  arrowHalfWidth: 3.5,
  // NEW (step 6): arrowheads are green: accent-700, Peruse's own accent
  // colour (the same as the citation marker below).
  arrowColor: '#1F5F46',
};

// NEW (step 5): one colour per kind, used for the markers on the lines AND
// the dots in the legend, so you can match them up.
// Record<LinkKind, ...>: add a kind and TypeScript insists on a colour.
// Blue and amber stay easy to tell apart for most people with colour
// blindness; the citation green is much darker than both, so it's set apart
// by lightness too.
const MARKER_COLORS: Record<LinkKind, string> = {
  // CHANGED (step 6): green (was dark slate), to match the green arrowheads:
  // green always means "citation".
  citation: LINE.arrowColor,
  sharedRefs: '#2563EB', // blue-600
  similarText: '#F59E0B', // amber-500
};

// NEW (step 5): the marker on each line: a small white pill at the line's
// middle holding one dot per kind of evidence, always in the legend's order.
// Graph units, like the cards, so markers grow and shrink with the zoom.
const MARKER = {
  dotRadius: 2.6,
  gap: 2, // space between dots
  padding: 2.4, // space between the dots and the pill's edge
  border: '#E2E8F0', // neutral-200, like every other border in Peruse
};

// Below this zoom the dots would be under ~1.5 px across: too small to tell
// apart, so the markers are left out (the line still shows).
const MIN_MARKER_SCALE = 0.6;

// The value `weight` of the way from `low` to `high`.
//   between([0.2, 0.9], 0) = 0.2,  between([0.2, 0.9], 1) = 0.9,
//   between([0.2, 0.9], 0.5) = 0.55 (halfway)
// [low, high] in the brackets "destructures" the pair into two names.
function between([low, high]: [number, number], weight: number): number {
  return low + (high - low) * weight;
}

// NEW (step 5): makes text safe to put inside HTML. The library shows hover
// text as HTML, so a "<" in a paper title would otherwise start a tag.
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;') // first, so the "&" of the others isn't escaped again
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// NEW: every kind, in the order the legend lists them.
// Object.keys always returns string[], even for a Record; `as LinkKind[]`
// tells TypeScript these strings are exactly our kinds (they are: the keys
// of LINK_KINDS can only be LinkKinds).
const ALL_KINDS = Object.keys(LINK_KINDS) as LinkKind[];

// (idOf MOVED to services/graphForces.ts in step 2: ForceGraphCanvas needs it too.)

// NEW: the card's measurements, in GRAPH units (the same units as node x/y).
// The canvas is already zoomed for us, so a 168-wide card grows and shrinks
// with the zoom, like an object on a map, text included.
const CARD = {
  width: 168,
  padding: 8, // space between the border and the text
  radius: 4, // rounded corners
  titleFontSize: 9,
  titleLineHeight: 11,
  titleMaxLines: 2,
  titleGap: 4, // space between the title and the author line
  metaFontSize: 7.5, // author and journal lines
  metaLineHeight: 10,
};
// Height = top padding + 2 title lines + gap + 2 meta lines + bottom padding.
// Every card is the same height (even with a 1-line title), so the collision
// force and the arrows can use one fixed size.
const CARD_HEIGHT =
  CARD.padding * 2 +
  CARD.titleLineHeight * CARD.titleMaxLines +
  CARD.titleGap +
  CARD.metaLineHeight * 2;

// Below this zoom, text would be under ~3 pixels tall: unreadable, and slow to
// draw. So zoomed-out cards are drawn as plain rectangles.
const MIN_TEXT_SCALE = 3 / CARD.metaFontSize;

// A point on the canvas.
interface Point {
  x: number;
  y: number;
}

// A node AFTER the simulation has placed it: d3 adds x and y.
// `&` = a GraphNode that ALSO has (optional) x and y.
type PlacedNode = GraphNode & { x?: number; y?: number };

// ---------- Text helpers ----------

// Cuts text to fit maxWidth, ending in "…".  ctx.measureText(...).width tells
// us how wide the text would be in the CURRENT font, so set the font first.
function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text; // already fits
  let end = text.length;
  // Remove one character at a time from the end until "text…" fits.
  while (
    end > 0 &&
    ctx.measureText(text.slice(0, end) + '…').width > maxWidth
  ) {
    end--;
  }
  return text.slice(0, end).trimEnd() + '…';
}

// Splits the title into at most maxLines lines that each fit maxWidth.
// Words go onto a line until the next one wouldn't fit; then a new line starts.
// The LAST allowed line takes all remaining words and is cut with "…".
function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean); // filter(Boolean) drops empty strings
  const lines: string[] = [];
  let current = ''; // the line being built

  for (let i = 0; i < words.length; i++) {
    const attempt = current ? `${current} ${words[i]}` : words[i];
    // Fits (or the line is empty, so the word must go here anyway) -> keep adding.
    if (!current || ctx.measureText(attempt).width <= maxWidth) {
      current = attempt;
      continue;
    }

    // Doesn't fit: the current line is finished.
    lines.push(fitText(ctx, current, maxWidth));
    // Only one line left? It gets every remaining word, cut with "…".
    if (lines.length === maxLines - 1) {
      lines.push(fitText(ctx, words.slice(i).join(' '), maxWidth));
      return lines;
    }
    current = words[i]; // start the next line with the word that didn't fit
  }

  if (current) lines.push(fitText(ctx, current, maxWidth));
  return lines;
}

// ---------- Shape helpers ----------

// Traces a rectangle with rounded corners. It only draws the OUTLINE PATH;
// ctx.fill() / ctx.stroke() afterwards actually paint it.
// arcTo(cornerX, cornerY, nextX, nextY, r) draws a straight edge plus a
// rounded corner of radius r, which is why there's one call per corner.
function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  width: number,
  height: number,
  r: number
) {
  const right = left + width;
  const bottom = top + height;
  ctx.beginPath();
  ctx.moveTo(left + r, top);
  ctx.arcTo(right, top, right, bottom, r); // top edge + top-right corner
  ctx.arcTo(right, bottom, left, bottom, r); // right edge + bottom-right corner
  ctx.arcTo(left, bottom, left, top, r); // bottom edge + bottom-left corner
  ctx.arcTo(left, top, right, top, r); // left edge + top-left corner
  ctx.closePath();
}

// Where does the straight line from `center` towards `toward` leave the card
// drawn around `center`? Arrows start and end there, at the card's border,
// instead of at its middle (where they'd be hidden under the card).
//
// The line leaves through a side edge after travelling halfWidth/|dx| of the
// way, or through the top/bottom after halfHeight/|dy| of the way; whichever
// comes first (Math.min) is the edge it really crosses.
// Returns null if `toward` is inside this card (the two cards overlap).
function cardEdgePoint(center: Point, toward: Point): Point | null {
  const dx = toward.x - center.x;
  const dy = toward.y - center.y;
  // Dividing by 0 gives Infinity in JavaScript, which Math.min simply ignores,
  // so a perfectly horizontal or vertical line still works.
  const scale = Math.min(
    CARD.width / 2 / Math.abs(dx),
    CARD_HEIGHT / 2 / Math.abs(dy)
  );
  if (scale >= 1) return null;
  return { x: center.x + dx * scale, y: center.y + dy * scale };
}

// Where a link's line starts (on the source card's border) and ends (on the
// target card's border). Used to DRAW the line and to paint its hover area.
// Returns null if it can't be drawn yet (not placed, or the cards overlap).
// CHANGED (step 5): simpler: one line per pair now, so no side lanes.
function linkEndpoints(link: GraphLink): { start: Point; end: Point } | null {
  // Once the graph is moving, source/target are the node objects (see idOf).
  // `as unknown as PlacedNode`: TypeScript thinks they're strings, so we
  // first say "forget what you think it is" (unknown), then "it's a node".
  const source = link.source as unknown as PlacedNode;
  const target = link.target as unknown as PlacedNode;
  if (source.x === undefined || source.y === undefined) return null;
  if (target.x === undefined || target.y === undefined) return null;

  const from: Point = { x: source.x, y: source.y };
  const to: Point = { x: target.x, y: target.y };

  // From one card's border to the other's (see cardEdgePoint).
  const start = cardEdgePoint(from, to);
  const end = cardEdgePoint(to, from);
  if (!start || !end) return null;
  return { start, end };
}

// MOVED out of drawLink (step 5) and made reusable, because a pair that
// cites each other now needs an arrowhead at BOTH ends of one line.
// Draws a filled triangle with its tip at `tip`, pointing away from `tail`.
// atan2 gives the line's direction as an angle; cos/sin turn an angle back
// into "how far across, how far down" for one unit of length.
function drawArrowhead(ctx: CanvasRenderingContext2D, tail: Point, tip: Point) {
  const angle = Math.atan2(tip.y - tail.y, tip.x - tail.x);
  const baseX = tip.x - LINE.arrowLength * Math.cos(angle); // step back along the line
  const baseY = tip.y - LINE.arrowLength * Math.sin(angle);
  const half = LINE.arrowHalfWidth;
  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  // The two back corners: step sideways from the base, at right angles
  // to the line (that's what -sin, +cos gives).
  ctx.lineTo(baseX - half * Math.sin(angle), baseY + half * Math.cos(angle));
  ctx.lineTo(baseX + half * Math.sin(angle), baseY - half * Math.cos(angle));
  ctx.closePath();
  ctx.fill();
}

// NEW (step 5): the marker in the middle of a line: a white pill with one
// coloured dot for each kind of evidence, in the legend's order.
//   kinds  - the kinds to show (already in order, already filtered)
//   center - the middle of the line
function drawMarker(
  ctx: CanvasRenderingContext2D,
  kinds: LinkKind[],
  center: Point
) {
  if (kinds.length === 0) return;
  const { dotRadius, gap, padding } = MARKER; // pull three fields out at once
  const diameter = dotRadius * 2;
  // Width: the dots, the gaps between them, and padding at both ends.
  const width =
    kinds.length * diameter + (kinds.length - 1) * gap + padding * 2;
  const height = diameter + padding * 2;
  const left = center.x - width / 2;
  const top = center.y - height / 2;

  // The pill: a rounded rectangle whose corner radius is half its height.
  roundedRectPath(ctx, left, top, width, height, height / 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 0.75;
  ctx.strokeStyle = MARKER.border;
  ctx.stroke();

  // The dots, left to right.
  kinds.forEach((kind, i) => {
    const dotX = left + padding + dotRadius + i * (diameter + gap);
    ctx.beginPath();
    ctx.arc(dotX, center.y, dotRadius, 0, Math.PI * 2); // a full circle
    ctx.fillStyle = MARKER_COLORS[kind];
    ctx.fill();
  });
}

// ---------- The legend ----------

// A small box listing each kind of evidence, with its marker colour, how
// many lines include it, and a checkbox. Then a key to the lines themselves.
// Its own component because it's a separate piece of the screen with its own
// inputs; CollectionGraph owns the state and passes it down as props.
// CHANGED (step 5): unticking a kind now means "don't count this as
// evidence": every line is recombined without it, so some fade or vanish.
interface GraphLegendProps {
  totalByKind: Record<LinkKind, number>; // lines that include each kind
  shownByKind: Record<LinkKind, number>; // ...of those, how many pass the slider
  hiddenKinds: Set<LinkKind>;
  onToggleKind: (kind: LinkKind) => void;
  minStrength: number; // NEW (step 2): the slider's value, 0 to 1
  onChangeMinStrength: (value: number) => void; // NEW
  showStrengthSlider: boolean; // NEW: only when some links are weaker than others
}

function GraphLegend({
  totalByKind,
  shownByKind,
  hiddenKinds,
  onToggleKind,
  minStrength,
  onChangeMinStrength,
  showStrengthSlider,
}: GraphLegendProps) {
  return (
    <div className={`${popover} absolute right-4 top-4 z-10 w-56 p-2`}>
      {/* CHANGED (step 5): "Linked by", since each row is now a kind of
          evidence on a line, not a line of its own. */}
      <p className={`${sectionLabel} px-1.5 pb-1`}>Linked by</p>
      {ALL_KINDS.map((kind) => {
        const count = totalByKind[kind];
        return (
          // A <label> around the checkbox makes the whole row clickable.
          // key = React's way to tell list rows apart between renders.
          <label
            key={kind}
            className={`flex h-7 items-center gap-2 rounded-md px-1.5 text-xs text-neutral-800 ${
              count === 0
                ? 'cursor-default opacity-50'
                : 'cursor-pointer hover:bg-neutral-50'
            }`}
          >
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-accent-700"
              checked={!hiddenKinds.has(kind)}
              disabled={count === 0} // nothing to show or hide yet
              onChange={() => onToggleKind(kind)}
            />
            {/* CHANGED (step 5): the kind's marker colour (was a sample line),
                so it matches the dots on the graph. `style={{...}}` sets one
                CSS value directly: here a colour that only exists in
                MARKER_COLORS, which Tailwind classes can't read.
                aria-hidden = screen readers skip it (the label says it). */}
            <span
              aria-hidden="true"
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: MARKER_COLORS[kind] }}
            />
            <span className="flex-1 truncate">{LINK_KINDS[kind].label}</span>
            {/* The number of lines with this evidence that pass the slider. */}
            <span className={countPill}>{shownByKind[kind]}</span>
          </label>
        );
      })}

      {/* NEW (step 5): a key to the lines, since they no longer look
          different by kind. Two small drawings, same colour as LINE. */}
      <div className="mt-1 space-y-1 border-t border-neutral-100 px-1.5 pt-2 text-[11px] text-neutral-600">
        <div className="flex items-center gap-2">
          {/* faint -> dark: the same line at two strengths */}
          <svg width="22" height="8" aria-hidden="true" className="shrink-0">
            <line
              x1="1"
              y1="4"
              x2="10"
              y2="4"
              stroke={LINE.color}
              strokeWidth="2"
              strokeOpacity={LINE.opacity[0]}
            />
            <line
              x1="12"
              y1="4"
              x2="21"
              y2="4"
              stroke={LINE.color}
              strokeWidth="2"
              strokeOpacity={LINE.opacity[1]}
            />
          </svg>
          <span>Darker line = stronger link</span>
        </div>
        <div className="flex items-center gap-2">
          <svg width="22" height="8" aria-hidden="true" className="shrink-0">
            <line
              x1="1"
              y1="4"
              x2="16"
              y2="4"
              stroke={LINE.color}
              strokeWidth="2"
            />
            {/* CHANGED (step 6): green, like the arrowheads on the graph */}
            <polygon points="15,1 21,4 15,7" fill={LINE.arrowColor} />
          </svg>
          {/* CHANGED (step 6): flipped back */}
          <span>Arrow: points to the cited paper</span>
        </div>
      </div>

      {/* NEW (step 2): hide weak links. Without it, a big collection becomes
          a "hairball": almost every pair shares a reference or two. */}
      {showStrengthSlider && (
        <div className="mt-1 border-t border-neutral-100 px-1.5 pt-2">
          <div className="flex items-center justify-between text-xs text-neutral-700">
            {/* htmlFor ties this label to the slider's id, for screen readers. */}
            <label htmlFor="min-link-strength">Minimum strength</label>
            {/* 0.25 -> "25%". tabular-nums stops the number wobbling as it changes. */}
            <span className="tabular-nums text-neutral-500">
              {Math.round(minStrength * 100)}%
            </span>
          </div>
          <input
            id="min-link-strength"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={minStrength}
            // e.target.value is always TEXT ("0.25"), so Number() turns it back into a number.
            onChange={(e) => onChangeMinStrength(Number(e.target.value))}
            className="mt-1 w-full accent-accent-700"
          />
        </div>
      )}
    </div>
  );
}

// ---------- The component ----------

interface CollectionGraphProps {
  papers: Paper[];
  onSelectPaper: (paper: Paper) => void;
  // NEW (step 4, replaces step 3's topic props): Europe PMC abstracts, for
  // the "similar wording" links. Optional (`?`), so the graph still works
  // anywhere these aren't passed in; it just compares titles only.
  onFetchMissingAbstracts?: (papers: Paper[]) => void; // useLibrary's fetchMissingAbstracts
  isFetchingAbstracts?: boolean;
  abstractsError?: string | null;
  // NEW (task #2): which saved layout to use (see services/graphLayoutCache.ts):
  // the open collection's id, or 'all' for All Papers. LibraryWorkspace sends it.
  layoutKey: string;
}

export default function CollectionGraph({
  papers,
  onSelectPaper,
  onFetchMissingAbstracts, // NEW (step 4)
  isFetchingAbstracts = false, // NEW: "= false" is the value when it isn't passed
  abstractsError = null, // NEW
  layoutKey, // NEW (task #2)
}: CollectionGraphProps) {
  const graphData = useMemo(() => buildConnectionsGraph(papers), [papers]);

  // Whenever the papers on show change (graph opened, another collection
  // picked, a paper added), ask the library to look up abstracts for any
  // that have never been looked up. The hook itself skips papers that
  // already have one (or a '' "none found") or no DOI, and won't run two
  // lookups at once, so calling it often is cheap. When abstracts arrive,
  // `papers` changes, the wording links are rebuilt with them, and this runs
  // once more, finds nothing missing and stops.
  // CHANGED (step 4): abstracts from Europe PMC (was topics from OpenAlex).
  useEffect(() => {
    onFetchMissingAbstracts?.(papers); // `?.` = only if it was passed in
  }, [papers, onFetchMissingAbstracts]);

  // NEW: the kinds you've switched OFF in the legend. Starts empty = all shown.
  // Storing the hidden ones (not the shown ones) means a kind added in a later
  // step is visible straight away, without touching this line.
  const [hiddenKinds, setHiddenKinds] = useState<Set<LinkKind>>(new Set());

  // NEW: flips one kind on/off. A Set inside state must be REPLACED, never
  // changed in place: React only re-renders when it sees a new object.
  // So: copy it (new Set(prev)), change the copy, return the copy.
  function toggleKind(kind: LinkKind) {
    setHiddenKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  }

  // The slider. Lines weaker than this are hidden.
  // Starts at 25% so a big collection doesn't open as a tangle; drag to 0 to
  // see every pair. A citation always gives full strength, so it passes.
  const [minStrength, setMinStrength] = useState(0.25);

  // NEW (step 5): the evidence on a line that COUNTS right now: every kind
  // that's ticked in the legend. `alsoCount` lets the legend ask "how many
  // lines would this kind give if it were ticked?" while it's unticked.
  function countedEvidence(
    link: GraphLink,
    alsoCount?: LinkKind
  ): LinkEvidence[] {
    return link.evidence.filter(
      (item) => item.kind === alsoCount || !hiddenKinds.has(item.kind)
    );
  }

  // NEW (step 5): each line's strength from the evidence that counts.
  // Computed once per change of ticks (not on every frame of the animation)
  // and kept in a Map whose keys are the link OBJECTS themselves: the library
  // hands drawLink those same objects, so .get(link) finds the answer.
  const shownWeight = useMemo(() => {
    const weights = new Map<GraphLink, number>();
    for (const link of graphData.links) {
      weights.set(link, combineWeights(countedEvidence(link)));
    }
    return weights;
    // countedEvidence reads hiddenKinds, so that's what should recompute this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphData, hiddenKinds]);

  // The ONE rule for "is this line on screen?". The drawing, the hover
  // areas, the counts and the green borders all ask this, so they can never
  // disagree.
  // CHANGED (step 5): uses the recombined strength. `> 0` as well, so a line
  // whose only evidence is unticked disappears even with the slider at 0.
  function isLinkShown(link: GraphLink): boolean {
    const weight = shownWeight.get(link) ?? 0;
    return weight > 0 && weight >= minStrength;
  }

  // An object with every kind set to 0, e.g. { citation: 0, sharedRefs: 0 }.
  // A function, because each count below needs its OWN fresh object.
  function zeroPerKind(): Record<LinkKind, number> {
    return Object.fromEntries(ALL_KINDS.map((kind) => [kind, 0])) as Record<
      LinkKind,
      number
    >;
  }

  // Two counts per kind for the legend.
  //   total - lines that include this kind at all (none = greyed-out checkbox)
  //   shown - of those, how many would be on screen with this kind counted
  //           (the number in the pill). Counting the kind even while it's
  //           unticked means the pill still says what ticking it would add.
  // CHANGED (step 5): counts LINES with this evidence (was links of a kind).
  const totalByKind = useMemo(() => {
    const counts = zeroPerKind();
    for (const link of graphData.links) {
      for (const item of link.evidence) counts[item.kind]++;
    }
    return counts;
  }, [graphData]);

  const shownByKind = useMemo(() => {
    const counts = zeroPerKind();
    for (const link of graphData.links) {
      for (const item of link.evidence) {
        const weight = combineWeights(countedEvidence(link, item.kind));
        if (weight > 0 && weight >= minStrength) counts[item.kind]++;
      }
    }
    return counts;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphData, hiddenKinds, minStrength]);

  // The slider only appears once some lines are weaker than others
  // (citations alone are all full strength, so it would do nothing).
  const hasGradedLinks = graphData.links.some((link) => link.weight < 1);

  // Only links you can SEE make a card count as "connected" (green border).
  // CHANGED (step 2): uses isLinkShown, so the slider counts too.
  // Uses idOf: this list is rebuilt when you change a setting, which happens
  // AFTER the library has swapped the ids for node objects.
  const connectedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const link of graphData.links) {
      if (!isLinkShown(link)) continue;
      ids.add(idOf(link.source));
      ids.add(idOf(link.target));
    }
    return ids;
    // isLinkShown reads shownWeight and minStrength, so those are the
    // values that should rebuild this list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphData, shownWeight, minStrength]);

  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });

  // The page's real font name, for the canvas text. next/font gives Inter a
  // generated name (like "__Inter_a1b2c3"), so we ask the browser what the
  // <body> is actually using instead of typing "Inter".
  const fontFamily = useRef('sans-serif');
  useEffect(() => {
    fontFamily.current =
      getComputedStyle(document.body).fontFamily || 'sans-serif';
  }, []);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const observer = new ResizeObserver(() => {
      // NEW (task #2): while the graph is hidden (List view) its box is 0 × 0.
      // Keep the last real size instead, so the view is unchanged when it
      // comes back.
      if (element.clientWidth === 0 || element.clientHeight === 0) return;
      setSize({ width: element.clientWidth, height: element.clientHeight });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // NEW: paints one paper card. Called for every node on every frame.
  //   globalScale = the current zoom (1 = normal, 2 = zoomed in twice as close)
  function drawCard(
    node: PlacedNode,
    ctx: CanvasRenderingContext2D,
    globalScale: number
  ) {
    if (node.x === undefined || node.y === undefined) return; // not placed yet

    const isConnected = connectedIds.has(node.id);
    // The node's x/y is the card's CENTRE; the canvas wants its top-left corner.
    const left = node.x - CARD.width / 2;
    const top = node.y - CARD_HEIGHT / 2;

    // 1. The card itself.
    roundedRectPath(ctx, left, top, CARD.width, CARD_HEIGHT, CARD.radius);
    ctx.fillStyle = isConnected
      ? GRAPH_COLORS.connectedFill
      : GRAPH_COLORS.isolatedFill;
    ctx.fill();
    // Border: 1.5 screen pixels for linked papers, 1 for the rest. Dividing by
    // globalScale keeps it the same thickness on screen at any zoom.
    ctx.lineWidth = (isConnected ? 1.5 : 1) / globalScale;
    ctx.strokeStyle = isConnected
      ? GRAPH_COLORS.connectedBorder
      : GRAPH_COLORS.isolatedBorder;
    ctx.stroke();

    // 2. The text, unless we're zoomed too far out to read it.
    if (globalScale < MIN_TEXT_SCALE) return;

    const textLeft = left + CARD.padding;
    const textWidth = CARD.width - CARD.padding * 2;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top'; // y = the TOP of the letters, so lines stack simply

    // Title: semibold (600), up to 2 lines.
    ctx.font = `600 ${CARD.titleFontSize}px ${fontFamily.current}`;
    ctx.fillStyle = GRAPH_COLORS.title;
    const titleLines = wrapText(ctx, node.title, textWidth, CARD.titleMaxLines);
    titleLines.forEach((line, i) => {
      ctx.fillText(
        line,
        textLeft,
        top + CARD.padding + i * CARD.titleLineHeight
      );
    });

    // The two meta lines always sit in the same place, under the title's space.
    const metaTop =
      top +
      CARD.padding +
      CARD.titleLineHeight * CARD.titleMaxLines +
      CARD.titleGap;

    // Authors and year: "Smith, et al. (2021)"
    ctx.font = `${CARD.metaFontSize}px ${fontFamily.current}`;
    ctx.fillStyle = GRAPH_COLORS.authors;
    ctx.fillText(fitText(ctx, node.authorYear, textWidth), textLeft, metaTop);

    // Journal, in italics like a reference list: "Nat. Commun."
    if (node.journal) {
      ctx.font = `italic ${CARD.metaFontSize}px ${fontFamily.current}`;
      ctx.fillStyle = GRAPH_COLORS.journal;
      ctx.fillText(
        fitText(ctx, node.journal, textWidth),
        textLeft,
        metaTop + CARD.metaLineHeight
      );
    }
  }

  // Paints one line between two cards, from the edge of one to the edge of
  // the other.
  // CHANGED (step 5): one line per pair, drawn the same way for every kind:
  //   darkness   - the strength of the evidence that counts (shownWeight)
  //   arrowheads - green, one at the CITED paper's end for each counted
  //                citation (two papers that cite each other get one at
  //                each end). CHANGED (step 6): green, and flipped back.
  //   marker     - a dot per counted kind, at the line's middle
  function drawLink(
    link: GraphLink,
    ctx: CanvasRenderingContext2D,
    globalScale: number
  ) {
    // The library already skips hidden lines (linkVisibility below);
    // this is a cheap second check, in case a frame is drawn mid-change.
    if (!isLinkShown(link)) return;

    const ends = linkEndpoints(link);
    if (!ends) return; // not placed yet, or the cards overlap
    const { start, end } = ends; // "destructuring": pull both fields out at once

    const counted = countedEvidence(link);
    const opacity = between(LINE.opacity, shownWeight.get(link) ?? 0);

    // save() remembers the canvas settings (colour, opacity...) and restore()
    // at the end puts them back, so this line's transparency doesn't leak
    // into whatever is drawn next.
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = LINE.color;
    ctx.fillStyle = LINE.arrowColor; // CHANGED (step 6): fill = the arrowheads, green
    // Divided by globalScale so it's the same thickness on screen at any zoom.
    ctx.lineWidth = LINE.width / globalScale;

    // 1. The line.
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();

    // 2. Arrowheads: for each counted citation, at its `to` end.
    // CHANGED (step 6): `to` is now the CITED paper (see LinkEvidence in
    // buildConnectionsGraph.ts), so arrows point at what's being cited. This
    // code didn't need to change: it follows the data.
    // Fully opaque (globalAlpha 1), so the green stays clear on any line.
    // link.target's card is at `end`, link.source's card is at `start`.
    ctx.globalAlpha = 1;
    const targetId = idOf(link.target);
    for (const item of counted) {
      if (!LINK_KINDS[item.kind].directed) continue;
      if (item.to === targetId) drawArrowhead(ctx, start, end);
      else drawArrowhead(ctx, end, start); // the cited paper is the source
    }

    // 3. The marker: which kinds of evidence this line has, as coloured dots.
    // Skipped when zoomed too far out to see the dots.
    // Never fainter than 60%, so a weak line's marker can still be read.
    if (globalScale >= MIN_MARKER_SCALE) {
      ctx.globalAlpha = Math.max(opacity, 0.6);
      const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      // The counted kinds in the legend's order, each once (two papers
      // citing each other have two citations but get one dark dot).
      const kinds = ALL_KINDS.filter((kind) =>
        counted.some((item) => item.kind === kind)
      );
      drawMarker(ctx, kinds, middle);
    }

    ctx.restore();
  }

  // NEW (step 5): the hover text for a line: one row per counted piece of
  // evidence. The library shows it as HTML, so each row is made safe with
  // escapeHtml and the rows are joined with <br> (a line break).
  function linkTooltip(link: GraphLink): string {
    return countedEvidence(link)
      .map((item) => `• ${escapeHtml(item.reason)}`)
      .join('<br>');
  }

  return (
    <div
      ref={containerRef}
      className="relative flex-1 overflow-hidden bg-white"
    >
      {graphData.links.length === 0 && (
        <p
          className={`${noticeInfo} absolute left-4 top-4 z-10 flex max-w-sm items-start gap-2`}
        >
          <Network className="mt-px h-3.5 w-3.5 shrink-0 text-neutral-500" />
          {/* CHANGED (step 4): links come from citations, shared references
              and similar wording. The first two need the paper's DOI (for its
              reference list); wording works from titles alone, but abstracts
              (found by DOI) make it much better. (FIXED in step 3: the old
              text pointed to a "Fetch citations" button Peruse doesn't have.) */}
          <span>
            No links between these papers yet. Links come from citations, shared
            references and similar wording in titles and abstracts.
          </span>
        </p>
      )}

      {/* The abstract lookup's status, bottom-left, only while it's running
          or after it failed. role="status" makes screen readers announce it
          when it appears.
          CHANGED (step 4): abstracts from Europe PMC (was OpenAlex topics). */}
      {(isFetchingAbstracts || abstractsError) && (
        <p
          role="status"
          className={`${noticeInfo} absolute bottom-4 left-4 z-10 max-w-sm`}
        >
          {isFetchingAbstracts
            ? 'Looking up abstracts on Europe PMC…'
            : `Couldn't load abstracts from Europe PMC (${abstractsError}). Similar-wording links use titles only for now.`}
        </p>
      )}

      {/* The legend, top-right, only once there's something to explain. */}
      {graphData.links.length > 0 && (
        <GraphLegend
          totalByKind={totalByKind}
          shownByKind={shownByKind}
          hiddenKinds={hiddenKinds}
          onToggleKind={toggleKind}
          minStrength={minStrength}
          onChangeMinStrength={setMinStrength}
          showStrengthSlider={hasGradedLinks}
        />
      )}

      <ForceGraphCanvas
        // NEW (task #2): passed straight through. ForceGraphCanvas uses it to
        // put the cards and the camera back where they were for this collection.
        layoutKey={layoutKey}
        // NEW: the card size, for the collision force in ForceGraphCanvas.
        cardWidth={CARD.width}
        cardHeight={CARD_HEIGHT}
        width={size.width}
        height={size.height}
        graphData={graphData}
        // The full title on hover, since the card may cut it short.
        // CHANGED (step 5): escapeHtml, as the library shows this as HTML too.
        nodeLabel={(node) => escapeHtml((node as GraphNode).label)}
        onNodeClick={(node) => {
          const paper = papers.find((p) => p.id === (node as GraphNode).id);
          if (paper) onSelectPaper(paper);
        }}
        // CHANGED: 'replace' = draw ONLY our card, no library dot underneath
        // (was 'after': the dot, then a label under it).
        nodeCanvasObjectMode={() => 'replace'}
        nodeCanvasObject={(node, ctx, globalScale) =>
          drawCard(node as PlacedNode, ctx, globalScale)
        }
        // NEW: the clickable/hoverable area. The library finds which node is
        // under the mouse by painting each node's area in a secret colour on a
        // hidden canvas; we paint the whole rectangle, so clicking anywhere on
        // a card opens it (not just a dot-sized spot in the middle).
        nodePointerAreaPaint={(node, color, ctx) => {
          const n = node as PlacedNode;
          if (n.x === undefined || n.y === undefined) return;
          ctx.fillStyle = color;
          ctx.fillRect(
            n.x - CARD.width / 2,
            n.y - CARD_HEIGHT / 2,
            CARD.width,
            CARD_HEIGHT
          );
        }}
        // Our own lines, edge to edge ('replace' = no library line).
        linkCanvasObjectMode={() => 'replace'}
        linkCanvasObject={(link, ctx, globalScale) =>
          drawLink(link as unknown as GraphLink, ctx, globalScale)
        }
        // The hoverable area of each line, the same trick as
        // nodePointerAreaPaint: an 8-pixel-wide strip from card edge to card
        // edge, so the 2-pixel lines are easy to hover.
        linkPointerAreaPaint={(link, color, ctx, globalScale) => {
          const ends = linkEndpoints(link as unknown as GraphLink);
          if (!ends) return;
          ctx.strokeStyle = color;
          ctx.lineWidth = 8 / globalScale;
          ctx.beginPath();
          ctx.moveTo(ends.start.x, ends.start.y);
          ctx.lineTo(ends.end.x, ends.end.y);
          ctx.stroke();
        }}
        // Hidden lines aren't drawn or hoverable. They're still part of the
        // layout, so hiding one doesn't make the cards jump around: the
        // picture stays put and only the lines disappear.
        linkVisibility={(link) => isLinkShown(link as unknown as GraphLink)}
        // Hover a line to see every reason it's there.
        // CHANGED (step 5): all the counted evidence, one row each.
        linkLabel={(link) => linkTooltip(link as unknown as GraphLink)}
      />
    </div>
  );
}
