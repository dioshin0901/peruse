// app/services/graphLayoutCache.ts
// NEW (v0.2alpha task #2): remembers where every card sat, and where the
// "camera" was (how far zoomed in, and which spot was in the middle), for
// each graph you've looked at.
//
// Why it's needed: the graph only exists while it's on screen. Switch to the
// List view (or another collection) and React throws the whole graph away;
// come back and it's built from nothing, so d3 scatters the cards and lays
// them out again, in a different arrangement each time.
//
// Why it lives HERE, in a plain file, and not in React state: everything
// written at the top level of a file (like `layouts` below) is created once,
// when the app first loads the file, and stays until the page is reloaded.
// Components that come and go can't take it with them.
//
// One saved layout per graph, keyed by the open collection's id ('all' for
// All Papers), so each collection keeps its own arrangement.

// The camera: the point in the middle of the view (in graph units, the same
// units as the cards' x/y) and the zoom (1 = normal, 2 = twice as close).
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

interface SavedLayout {
  // paper id -> where its card's centre was
  positions: Map<string, { x: number; y: number }>;
  camera: Camera | null; // null = never saved (the graph will zoom-to-fit)
}

// The memory itself. Not exported: other files go through the functions below.
const layouts = new Map<string, SavedLayout>();

// The saved layout for one graph, making an empty one the first time.
function layoutFor(key: string): SavedLayout {
  let layout = layouts.get(key);
  if (!layout) {
    layout = { positions: new Map(), camera: null };
    layouts.set(key, layout);
  }
  return layout;
}

// The only parts of a node these functions need. Both our GraphNode and the
// library's NodeObject fit this shape, so both files can use them.
// (`id` can be a number in the library's type, hence String() below.)
interface PositionedNode {
  id?: string | number;
  x?: number;
  y?: number;
}

// Puts each card back where it was last time, BEFORE the graph starts.
// d3 only scatters nodes that don't have an x and y yet, so a node that
// already has them simply starts there. Papers we've never seen (just added)
// have nothing saved, keep no x/y, and get placed by d3 as usual.
export function restorePositions(key: string, nodes: PositionedNode[]): void {
  const saved = layoutFor(key).positions;
  for (const node of nodes) {
    const position = saved.get(String(node.id));
    if (!position) continue; // a new paper: let d3 place it
    node.x = position.x;
    node.y = position.y;
  }
}

// Writes down where every card is right now.
export function rememberPositions(key: string, nodes: PositionedNode[]): void {
  const saved = layoutFor(key).positions;
  for (const node of nodes) {
    if (node.x === undefined || node.y === undefined) continue; // not placed yet
    saved.set(String(node.id), { x: node.x, y: node.y });
  }
}

export function getSavedCamera(key: string): Camera | null {
  return layoutFor(key).camera;
}

export function rememberCamera(key: string, camera: Camera): void {
  layoutFor(key).camera = camera;
}
