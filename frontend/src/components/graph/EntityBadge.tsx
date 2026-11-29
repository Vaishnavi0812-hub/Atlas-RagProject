import { cn } from "@/lib/cn";
import { styleFor } from "./entityStyles";

const SHAPE_CLASS: Record<string, string> = {
  ellipse: "rounded-full",
  "round-rectangle": "rounded-[3px]",
  rectangle: "rounded-none",
  diamond: "rotate-45 scale-[0.8] rounded-[1px]",
  hexagon: "[clip-path:polygon(25%_5%,75%_5%,100%_50%,75%_95%,25%_95%,0_50%)]",
  octagon: "[clip-path:polygon(30%_0,70%_0,100%_30%,100%_70%,70%_100%,30%_100%,0_70%,0_30%)]",
  triangle: "[clip-path:polygon(50%_5%,100%_95%,0_95%)]",
  tag: "[clip-path:polygon(0_0,75%_0,100%_50%,75%_100%,0_100%)]",
  "round-tag": "rounded-[4px] [clip-path:polygon(0_0,78%_0,100%_50%,78%_100%,0_100%)]",
  barrel: "rounded-[40%/20%]",
};

/** Small swatch matching the node's colour and shape on the canvas. */
export function EntitySwatch({ type, size = 12 }: { type: string; size?: number }) {
  const s = styleFor(type);
  return (
    <span
      aria-hidden
      className={cn("inline-block shrink-0", SHAPE_CLASS[s.shape])}
      style={{ width: size, height: size, backgroundColor: s.color }}
    />
  );
}

export function EntityTypeBadge({ type }: { type: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-graphite-900/[0.05] px-2 py-0.5 font-mono text-[0.65rem] font-medium uppercase tracking-wider text-graphite-700">
      <EntitySwatch type={type} size={9} />
      {styleFor(type).label}
    </span>
  );
}
