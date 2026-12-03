// app/services/graphForces.ts
// NEW (v0.2alpha): keeps the rectangular paper cards from piling on top of each other.
//
// How the graph moves: react-force-graph runs a "force simulation" (from d3).
// Many times a second it calls every registered force; each force nudges the
// nodes' velocities (vx, vy), then the simulation moves each node by its velocity.
// The built-in forces are:
//   'charge' - every node pushes every other node away a little
//   'link'   - each arrow pulls its two papers towards a set distance
//   'center' - keeps the whole picture in the middle
// None of them know our nodes are wide rectangles (they treat nodes as points),
// so cards overlapped. This file adds one more force: 'collide', for rectangles.

// The parts of a node the simulation reads and changes.
// d3 adds x/y (position) and vx/vy (velocity) to each node object.
// They're optional (`?`) because a brand-new node has none yet.
interface SimNode {
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
}

// MOVED here from ConnectionsGraph.tsx (step 2), because ForceGraphCanvas
// needs it too: one copy, imported by both.
// A link's end as a paper id, whatever form it's in. Links start with ids in
// source/target, but the graph library swaps them for the node OBJECTS once
// it starts, so code that runs later gets an object where it expects an id.
// `unknown` = "could be anything; check before use".
export function idOf(end: unknown): string {
  return typeof end === 'object' && end !== null
    ? String((end as { id?: unknown }).id) // a node object: take its id
    : String(end); // already an id
}

// NEW (step 6): a gentle pull of every card towards the middle of the graph.
// Since step 6, only citations pull cards together. A paper with no
// citations to the others has nothing holding it, and the 'charge' force
// (every card pushes every other away) would drift it off to the far edges.
// This pulls each card back towards (0, 0), more strongly the further out
// it is, like a weak spring to the centre. (It's what d3's forceX(0) and
// forceY(0) do; written here because Peruse doesn't import d3 directly.)
//   strength - how strong the spring is. Small, so citations and the push
//              between cards still decide the layout; this only keeps
//              stray cards from wandering off.
// CHANGED: default 0.01 (was 0.04, which squeezed cards closer together than
// one card is wide, so the whole graph bunched up in the middle).
export function centerPull(strength = 0.01) {
  let nodes: SimNode[] = [];

  // `alpha` is the simulation's "temperature": high at the start, cooling
  // to 0 as the layout settles, so every force calms down together.
  function force(alpha: number) {
    for (const node of nodes) {
      if (node.x === undefined || node.y === undefined) continue;
      // Towards 0: a card at x = 200 is nudged left, at x = -200 right.
      node.vx = (node.vx ?? 0) - node.x * strength * alpha;
      node.vy = (node.vy ?? 0) - node.y * strength * alpha;
    }
  }

  force.initialize = (newNodes: SimNode[]) => {
    nodes = newNodes;
  };

  return force;
}

// Returns a force function that d3 can register, e.g.
//     graph.d3Force('collide', rectangleCollide(168, 62));
//   width, height - the card size, in the same units as node positions
//   gap           - empty space to keep between neighbouring cards
//   strength      - 0 to 1: how much of an overlap is undone per tick
//                   (below 1, so cards slide apart smoothly instead of jumping)
export function rectangleCollide(
  width: number,
  height: number,
  gap = 16,
  strength = 0.5
) {
  // The simulation's node list. d3 hands it to us through initialize() below,
  // and again whenever the papers change.
  let nodes: SimNode[] = [];

  // Called on every tick. Checks every PAIR of cards once
  // (j starts at i + 1, so A-B is checked but B-A isn't checked again).
  function force() {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        if (a.x === undefined || a.y === undefined) continue;
        if (b.x === undefined || b.y === undefined) continue;

        // How far apart the two centres are, sideways and up-down.
        const dx = b.x - a.x;
        const dy = b.y - a.y;

        // Two centres must be at least one card-width apart sideways, OR one
        // card-height apart up-down, or the cards overlap. These are "how much
        // too close" on each axis; zero or less means "far enough".
        const overlapX = width + gap - Math.abs(dx);
        const overlapY = height + gap - Math.abs(dy);
        if (overlapX <= 0 || overlapY <= 0) continue; // not touching

        // Push along whichever axis needs the SMALLER move to separate them.
        // Each card takes half the push, in opposite directions.
        // (dx >= 0 ? 1 : -1) = "is b to the right of a?" -> push b right, a left.
        if (overlapX < overlapY) {
          const push = (overlapX / 2) * strength * (dx >= 0 ? 1 : -1);
          a.vx = (a.vx ?? 0) - push;
          b.vx = (b.vx ?? 0) + push;
        } else {
          const push = (overlapY / 2) * strength * (dy >= 0 ? 1 : -1);
          a.vy = (a.vy ?? 0) - push;
          b.vy = (b.vy ?? 0) + push;
        }
      }
    }
  }

  // d3 calls this to give the force its nodes. In JavaScript a function is
  // also an object, so we can hang this extra function on it as a property.
  force.initialize = (newNodes: SimNode[]) => {
    nodes = newNodes;
  };

  return force;
}
