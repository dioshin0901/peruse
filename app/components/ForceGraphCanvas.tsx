'use client';

// app/components/ForceGraphCanvas.tsx
// NEW (v0.2alpha): a thin wrapper around react-force-graph-2d.
//
// Why it exists: ConnectionsGraph needs to change the graph's forces (so the
// rectangle cards don't overlap). Forces are changed through the graph's "ref"
// (a handle on the live graph object: graph.d3Force(...)). But the graph has to
// be loaded with next/dynamic (it touches `window`, which the server doesn't
// have), and next/dynamic does NOT pass a ref through to the component inside.
//
// The fix: this file imports the graph directly and holds the ref itself.
// ConnectionsGraph loads THIS file with next/dynamic instead, so the
// window problem is still avoided, and the ref lives where it works.
//
// CHANGED (task #2): it also keeps the picture stable when you leave the
// graph and come back. As the cards move it writes down where they are, and
// when you leave it writes down the camera (zoom + centre), all in
// services/graphLayoutCache.ts. ConnectionsGraph puts the cards back from
// there; this file puts the camera back.

import { useEffect, useRef } from 'react';
import ForceGraph2D from 'react-force-graph-2d';
// `import type` = types only; nothing is added to the browser's JavaScript.
import type {
  ForceGraphMethods,
  ForceGraphProps,
  LinkObject,
  NodeObject,
} from 'react-force-graph-2d';
// CHANGED: + idOf (step 2), + centerPull (step 6)
import { centerPull, idOf, rectangleCollide } from '../services/graphForces';
// NEW (task #2): the layout memory.
import {
  getSavedCamera,
  rememberCamera,
  rememberPositions,
} from '../services/graphLayoutCache';

// NEW: how strongly every card is pulled towards the middle (see centerPull
// in services/graphForces.ts). Written here, at the top, so it's easy to tune:
//   higher -> a tighter, more crowded graph
//   lower  -> more spread out, but cards with no citations wander further
// In a test with two cards pushing each other apart, they settled this far
// apart (a card is 168 wide):
//   0.04 -> 123 (squashed together)   0.02 -> 184
//   0.01 -> 261 (a comfortable gap)   0    -> 411 (no pull at all)
const CENTER_PULL_STRENGTH = 0.01;

// Every normal graph prop (graphData, width, nodeCanvasObject...), plus the
// card size, which the collision force needs.
// `&` joins two types into one that has the fields of both.
type ForceGraphCanvasProps = ForceGraphProps & {
  cardWidth: number;
  cardHeight: number;
  // NEW (task #2): which saved layout this graph uses (the open collection's
  // id, or 'all'). The same key ConnectionsGraph restored the cards from.
  layoutKey: string;
};

export default function ForceGraphCanvas({
  cardWidth,
  cardHeight,
  layoutKey, // NEW (task #2)
  ...graphProps // `...` gathers every OTHER prop into one object
}: ForceGraphCanvasProps) {
  // useRef<T>() starts as undefined; React fills .current with the live
  // graph object once <ForceGraph2D> appears on screen.
  const graphRef = useRef<ForceGraphMethods<NodeObject, LinkObject>>();

  // true once this graph's view has been set up: either zoomed-to-fit, or
  // put back where you left it. While it's false, the first time the layout
  // settles the view zooms to fit. A ref, not state: changing it never needs
  // a re-render.
  const hasFitted = useRef(false);

  // CHANGED (task #2): replaces "re-fit whenever graphData changes".
  // That old rule re-zoomed every time `papers` changed at all (abstracts
  // arriving, a highlight saved in the reader), which made the view jump.
  // Now the camera only changes when you switch to a DIFFERENT graph
  // (layoutKey), and comes back exactly as you left it.
  //
  // Runs when the graph first appears, and again whenever layoutKey changes.
  useEffect(() => {
    // Keep our own copy of the graph object. By the time the cleanup below
    // runs (when you leave), React has already emptied graphRef.current,
    // but this copy still works.
    const graph = graphRef.current;
    if (!graph) return;

    const saved = getSavedCamera(layoutKey);
    if (saved) {
      // Been here before: put the camera back instantly (0 ms = no animation).
      // Zoom first, then centre, so the centre is exactly the saved one.
      graph.zoom(saved.zoom, 0);
      graph.centerAt(saved.x, saved.y, 0);
      hasFitted.current = true; // don't zoom-to-fit over it
    } else {
      hasFitted.current = false; // first visit: zoom-to-fit once it settles
    }

    // The function returned from an effect is its "cleanup". React runs it
    // when the graph is removed (you switched to List) AND just before this
    // effect runs again for a new layoutKey (you picked another collection).
    // Either way it's the moment you're leaving THIS view, and `layoutKey`
    // here is still the old one, so the camera is saved under the right name.
    return () => {
      // Only save a view that was really set up. (In development, React
      // mounts every component, removes it and mounts it again straight away
      // to catch bugs; without this check that instant removal would save
      // the default camera, and the graph would never zoom-to-fit.)
      if (!hasFitted.current) return;
      // Called with no arguments, zoom() and centerAt() REPORT the current
      // values instead of changing them.
      const centre = graph.centerAt();
      rememberCamera(layoutKey, { x: centre.x, y: centre.y, zoom: graph.zoom() });
    };
  }, [layoutKey]);

  // Set up the forces. Runs after the first render (when graphRef is filled)
  // and again only if the card size changes.
  useEffect(() => {
    const graph = graphRef.current;
    if (!graph) return;

    // Cards must not overlap.
    graph.d3Force('collide', rectangleCollide(cardWidth, cardHeight));
    // NEW (step 6): keep cards with no citations from drifting away, now that
    // only citations pull cards together (see the link strength below).
    // CHANGED: uses CENTER_PULL_STRENGTH (top of this file), 0.01 instead of 0.04.
    graph.d3Force('centerPull', centerPull(CENTER_PULL_STRENGTH));
    // Push papers further apart than the default -30 (made for small dots).
    // `?.` = only call strength() if the force exists.
    graph.d3Force('charge')?.strength(-300);
    // Make an arrow's natural length longer than a card, so linked cards
    // sit side by side with room for the arrow between them.
    graph.d3Force('link')?.distance(cardWidth * 1.4);
    // Restart the movement so the new forces take effect straight away.
    graph.d3ReheatSimulation();
  }, [cardWidth, cardHeight]);

  // How hard each line pulls its two cards together.
  // d3's normal rule is: pull = 1 / (links on the LESS busy of the two cards),
  // so a paper with many links isn't yanked in all directions at once.
  // We keep that rule and multiply it by the link's layout weight (0 to 1).
  // Runs whenever the papers (and so the links) change.
  //
  // CHANGED (step 6): uses `layoutWeight`, which counts only citations, so
  // citations alone shape the graph. Lines with only shared references or
  // similar wording pull with 0: they're "loose", and stretch between
  // wherever their cards end up. (Before, every line pulled by its full
  // weight, so similarity lines decided the layout as much as citations.)
  useEffect(() => {
    const graph = graphRef.current;
    const links = graphProps.graphData?.links;
    if (!graph || !links) return;

    // Our links carry a layoutWeight; anything without one (a link from
    // somewhere else) falls back to its weight, then to full strength.
    const layoutWeightOf = (link: LinkObject): number =>
      typeof link.layoutWeight === 'number'
        ? link.layoutWeight
        : typeof link.weight === 'number'
          ? link.weight
          : 1;

    // How many PULLING links touch each paper. CHANGED (step 6): loose lines
    // aren't counted, or a paper with many similarity lines would have its
    // citations' pull divided between links that don't pull at all.
    // idOf copes with either form of source/target (see services/graphForces.ts).
    const linkCount = new Map<string, number>();
    for (const link of links) {
      if (layoutWeightOf(link) === 0) continue;
      for (const end of [link.source, link.target]) {
        const id = idOf(end);
        linkCount.set(id, (linkCount.get(id) ?? 0) + 1);
      }
    }

    graph.d3Force('link')?.strength((link: LinkObject) => {
      const weight = layoutWeightOf(link);
      if (weight === 0) return 0; // a loose line: no pull at all
      const fewerLinks = Math.min(
        linkCount.get(idOf(link.source)) ?? 1,
        linkCount.get(idOf(link.target)) ?? 1
      );
      return weight / fewerLinks;
    });
    graph.d3ReheatSimulation();
  }, [graphProps.graphData]);

  return (
    <ForceGraph2D
      ref={graphRef}
      {...graphProps} // `...` spreads every prop from ConnectionsGraph back out here
      // NEW (task #2): after every step of movement, write down where the
      // cards are. Ticks only happen while cards are moving (the layout
      // settling, or you dragging one), so this costs nothing once it's still.
      // The nodes and the key both come from THIS render, so they always match.
      onEngineTick={() => {
        rememberPositions(layoutKey, graphProps.graphData?.nodes ?? []);
        graphProps.onEngineTick?.(); // in case a parent ever passes its own
      }}
      onEngineStop={() => {
        if (hasFitted.current) return;
        hasFitted.current = true;
        // 400 ms animation, 40 px margin around the cards.
        graphRef.current?.zoomToFit(400, 40);
      }}
    />
  );
}
