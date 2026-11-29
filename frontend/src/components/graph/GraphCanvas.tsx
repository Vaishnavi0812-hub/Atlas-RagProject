/**
 * Cytoscape.js canvas for the knowledge graph.
 *
 * Elements always come from the API (real Neo4j data). The canvas keeps a
 * bounded working set: it starts from an overview and grows only when the
 * user expands a node, so large graphs never load wholesale into the browser.
 */
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import cytoscape, { type Core, type ElementDefinition, type StylesheetJson } from "cytoscape";
import fcose from "cytoscape-fcose";
import type { GraphData } from "@/lib/api";
import { relationLabel, styleFor } from "./entityStyles";

cytoscape.use(fcose);

export type GraphCanvasHandle = {
  setData: (data: GraphData) => void;
  merge: (data: GraphData, anchorId?: string) => number;
  focusNeighborhood: (id: string) => void;
  highlightPath: (nodeIds: string[], edgeIds: string[]) => void;
  clearHighlight: () => void;
  setHidden: (types: Set<string>, relationTypes: Set<string>) => void;
  zoom: (factor: number) => void;
  fit: () => void;
  center: (id: string) => void;
  has: (id: string) => boolean;
  size: () => { nodes: number; edges: number };
};

type Props = {
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (id: string | null) => void;
  onExpand: (id: string) => void;
};

const FONT = '"Instrument Sans", system-ui, sans-serif';

const STYLESHEET: StylesheetJson = [
  {
    selector: "node",
    style: {
      "background-color": "data(color)",
      shape: "data(shape)" as never,
      width: "mapData(weight, 1, 12, 26, 58)",
      height: "mapData(weight, 1, 12, 26, 58)",
      label: "data(label)",
      "font-family": FONT,
      "font-size": 11,
      "font-weight": 500,
      color: "#202124",
      "text-valign": "bottom",
      "text-margin-y": 6,
      "text-wrap": "ellipsis",
      "text-max-width": "130px",
      "text-background-color": "#F4EFE6",
      "text-background-opacity": 0.85,
      "text-background-padding": "2px",
      "text-background-shape": "roundrectangle",
      "border-width": 2,
      "border-color": "#FFFFFF",
      "transition-property": "opacity, border-width, border-color",
      "transition-duration": 200,
      "min-zoomed-font-size": 7,
    },
  },
  {
    selector: "edge",
    style: {
      width: "mapData(confidence, 0.5, 1, 1, 2.2)",
      "line-color": "#BFB29C",
      "target-arrow-color": "#BFB29C",
      "target-arrow-shape": "triangle",
      "arrow-scale": 0.8,
      "curve-style": "bezier",
      label: "data(label)",
      "font-family": FONT,
      "font-size": 8.5,
      color: "#76777D",
      "text-rotation": "autorotate",
      "text-background-color": "#F4EFE6",
      "text-background-opacity": 0.9,
      "text-background-padding": "1px",
      "min-zoomed-font-size": 9,
      "transition-property": "opacity, line-color, width",
      "transition-duration": 200,
    },
  },
  { selector: ".faded", style: { opacity: 0.1, "text-opacity": 0 } },
  { selector: "node.focus", style: { "border-width": 4, "border-color": "#FF7849", "z-index": 20 } },
  { selector: "node.neighbor", style: { "border-color": "#FFAA8B", "border-width": 3 } },
  {
    selector: "edge.highlight",
    style: { "line-color": "#FF7849", "target-arrow-color": "#FF7849", width: 2.6, color: "#202124", "z-index": 15 },
  },
  { selector: "node.path", style: { "border-width": 4, "border-color": "#4776D0", "z-index": 20 } },
  {
    selector: "edge.path",
    style: { "line-color": "#4776D0", "target-arrow-color": "#4776D0", width: 3.4, color: "#2F58A8", "z-index": 18 },
  },
  { selector: "edge.edge-selected", style: { "line-color": "#202124", "target-arrow-color": "#202124", width: 3 } },
  { selector: ".hidden", style: { display: "none" } },
];

function toElements(data: GraphData): ElementDefinition[] {
  const nodes: ElementDefinition[] = data.nodes.map((n) => {
    const style = styleFor(n.type);
    return {
      group: "nodes",
      data: {
        id: n.id,
        label: n.name,
        type: n.type,
        color: style.color,
        shape: style.shape,
        weight: Math.max(1, Math.min(12, (n.degree ?? 0) + n.mention_count)),
      },
    };
  });
  const ids = new Set(data.nodes.map((n) => n.id));
  const edges: ElementDefinition[] = data.edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    .map((e) => ({
      group: "edges",
      data: {
        id: e.id,
        source: e.source,
        target: e.target,
        type: e.type,
        label: relationLabel(e.type),
        confidence: e.confidence ?? 0.7,
      },
    }));
  return [...nodes, ...edges];
}

const LAYOUT = {
  name: "fcose",
  animate: true,
  animationDuration: 600,
  animationEasing: "ease-out",
  quality: "default",
  nodeRepulsion: 7000,
  idealEdgeLength: 120,
  edgeElasticity: 0.35,
  nodeSeparation: 90,
  padding: 40,
} as const;

export const GraphCanvas = forwardRef<GraphCanvasHandle, Props>(function GraphCanvas(
  { onSelectNode, onSelectEdge, onExpand },
  ref,
) {
  const container = useRef<HTMLDivElement>(null);
  const cyRef = useRef<Core | null>(null);
  const handlers = useRef({ onSelectNode, onSelectEdge, onExpand });
  handlers.current = { onSelectNode, onSelectEdge, onExpand };

  useEffect(() => {
    const cy = cytoscape({
      container: container.current,
      style: STYLESHEET,
      minZoom: 0.15,
      maxZoom: 3,
      wheelSensitivity: 0.3,
      boxSelectionEnabled: false,
    });
    cy.on("tap", "node", (e) => handlers.current.onSelectNode(e.target.id()));
    cy.on("tap", "edge", (e) => handlers.current.onSelectEdge(e.target.id()));
    cy.on("dbltap", "node", (e) => handlers.current.onExpand(e.target.id()));
    cy.on("tap", (e) => {
      if (e.target === cy) {
        handlers.current.onSelectNode(null);
        handlers.current.onSelectEdge(null);
      }
    });
    cy.on("mouseover", "node, edge", () => container.current && (container.current.style.cursor = "pointer"));
    cy.on("mouseout", "node, edge", () => container.current && (container.current.style.cursor = "default"));
    cyRef.current = cy;
    return () => {
      cy.destroy();
      cyRef.current = null;
    };
  }, []);

  useImperativeHandle(ref, () => ({
    setData(data) {
      const cy = cyRef.current;
      if (!cy) return;
      cy.elements().remove();
      cy.add(toElements(data));
      cy.layout({ ...LAYOUT, randomize: true } as never).run();
    },
    merge(data, anchorId) {
      const cy = cyRef.current;
      if (!cy) return 0;
      const anchor = anchorId ? cy.getElementById(anchorId) : null;
      const origin = anchor && anchor.nonempty() ? anchor.position() : { x: 0, y: 0 };
      const fresh = toElements(data).filter((el) => cy.getElementById(el.data.id as string).empty());
      const freshNodes = fresh.filter((el) => el.group === "nodes");
      // New nodes start near their anchor so the layout animates them outward.
      freshNodes.forEach((el, i) => {
        const angle = (2 * Math.PI * i) / Math.max(freshNodes.length, 1);
        el.position = { x: origin.x + Math.cos(angle) * 60, y: origin.y + Math.sin(angle) * 60 };
      });
      cy.add(fresh);
      if (fresh.length) cy.layout({ ...LAYOUT, randomize: false } as never).run();
      return freshNodes.length;
    },
    focusNeighborhood(id) {
      const cy = cyRef.current;
      if (!cy) return;
      const node = cy.getElementById(id);
      if (node.empty()) return;
      cy.elements().removeClass("focus neighbor highlight faded path edge-selected");
      const hood = node.closedNeighborhood();
      cy.elements().not(hood).addClass("faded");
      node.addClass("focus");
      node.neighborhood("node").addClass("neighbor");
      node.connectedEdges().addClass("highlight");
    },
    highlightPath(nodeIds, edgeIds) {
      const cy = cyRef.current;
      if (!cy) return;
      cy.elements().removeClass("focus neighbor highlight faded path edge-selected");
      const ids = new Set([...nodeIds, ...edgeIds]);
      const path = cy.elements().filter((el) => ids.has(el.id()));
      cy.elements().not(path).addClass("faded");
      path.addClass("path");
      cy.animate({ fit: { eles: path, padding: 80 }, duration: 500, easing: "ease-out" });
    },
    clearHighlight() {
      cyRef.current?.elements().removeClass("focus neighbor highlight faded path edge-selected");
    },
    setHidden(types, relationTypes) {
      const cy = cyRef.current;
      if (!cy) return;
      cy.batch(() => {
        cy.nodes().forEach((n) => {
          n.toggleClass("hidden", types.has(n.data("type")));
        });
        cy.edges().forEach((e) => {
          e.toggleClass(
            "hidden",
            relationTypes.has(e.data("type")) || e.source().hasClass("hidden") || e.target().hasClass("hidden"),
          );
        });
      });
    },
    zoom(factor) {
      const cy = cyRef.current;
      if (!cy) return;
      cy.animate({
        zoom: { level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } },
        duration: 200,
      });
    },
    fit() {
      cyRef.current?.animate({ fit: { eles: cyRef.current.elements(":visible"), padding: 40 }, duration: 400 });
    },
    center(id) {
      const cy = cyRef.current;
      const node = cy?.getElementById(id);
      if (cy && node && node.nonempty()) cy.animate({ center: { eles: node }, zoom: Math.max(cy.zoom(), 1), duration: 400 });
    },
    has(id) {
      return !!cyRef.current?.getElementById(id).nonempty();
    },
    size() {
      const cy = cyRef.current;
      return { nodes: cy?.nodes().length ?? 0, edges: cy?.edges().length ?? 0 };
    },
  }));

  return <div ref={container} className="h-full w-full" aria-label="Knowledge graph canvas" role="img" />;
});
