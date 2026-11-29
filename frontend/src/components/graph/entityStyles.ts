/**
 * Visual vocabulary for entity types, built only from the ATLAS palette
 * (graphite, persimmon, sand, cobalt, gold and their tints). Shape carries
 * meaning too, so types stay distinguishable without relying on colour alone.
 */

export type NodeShape =
  | "ellipse"
  | "round-rectangle"
  | "rectangle"
  | "diamond"
  | "hexagon"
  | "octagon"
  | "triangle"
  | "tag"
  | "barrel"
  | "round-tag";

export type EntityStyle = { label: string; color: string; text: string; shape: NodeShape; family: string };

export const ENTITY_STYLES: Record<string, EntityStyle> = {
  Company: { label: "Company", color: "#202124", text: "#F4EFE6", shape: "ellipse", family: "Organizations" },
  Vendor: { label: "Vendor", color: "#FF7849", text: "#202124", shape: "ellipse", family: "Organizations" },
  Department: { label: "Department", color: "#55565C", text: "#F4EFE6", shape: "round-rectangle", family: "Organizations" },
  Person: { label: "Person", color: "#F0DEBA", text: "#202124", shape: "ellipse", family: "Organizations" },
  Product: { label: "Product", color: "#4776D0", text: "#FFFFFF", shape: "round-rectangle", family: "Offerings" },
  Component: { label: "Component", color: "#93AEE3", text: "#202124", shape: "round-rectangle", family: "Offerings" },
  Service: { label: "Service", color: "#2F58A8", text: "#FFFFFF", shape: "round-rectangle", family: "Offerings" },
  Technology: { label: "Technology", color: "#76777D", text: "#FFFFFF", shape: "hexagon", family: "Offerings" },
  Asset: { label: "Asset", color: "#9A9AA0", text: "#202124", shape: "barrel", family: "Offerings" },
  Contract: { label: "Contract", color: "#D6AD64", text: "#202124", shape: "rectangle", family: "Commitments" },
  Project: { label: "Project", color: "#A47F3A", text: "#FFFFFF", shape: "diamond", family: "Commitments" },
  Regulation: { label: "Regulation", color: "#E85F2F", text: "#FFFFFF", shape: "octagon", family: "Governance" },
  Policy: { label: "Policy", color: "#FFAA8B", text: "#202124", shape: "octagon", family: "Governance" },
  FinancialFigure: { label: "Financial", color: "#BFB29C", text: "#202124", shape: "tag", family: "Values" },
  Date: { label: "Date", color: "#DACFBC", text: "#202124", shape: "round-tag", family: "Values" },
  Location: { label: "Location", color: "#3A3B40", text: "#F4EFE6", shape: "triangle", family: "Values" },
};

export const FALLBACK_STYLE: EntityStyle = { label: "Other", color: "#9A9AA0", text: "#202124", shape: "ellipse", family: "Other" };

export const styleFor = (type: string): EntityStyle => ENTITY_STYLES[type] ?? FALLBACK_STYLE;

export const RELATION_LABEL: Record<string, string> = {
  SUPPLIES: "supplies",
  MANUFACTURES: "manufactures",
  DEPENDS_ON: "depends on",
  USES: "uses",
  PART_OF: "part of",
  OWNED_BY: "owned by",
  GOVERNED_BY: "governed by",
  PARTY_TO: "party to",
  SIGNED_WITH: "signed with",
  EXPIRES_ON: "expires on",
  HAS_VALUE: "has value",
  LOCATED_IN: "located in",
  AFFECTS: "affects",
  FUNDED_BY: "funded by",
  RESPONSIBLE_FOR: "responsible for",
  ASSOCIATED_WITH: "associated with",
};

export const relationLabel = (type: string) => RELATION_LABEL[type] ?? type.toLowerCase().replace(/_/g, " ");
