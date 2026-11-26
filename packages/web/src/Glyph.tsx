import type { GlyphName } from "./diagramStyle";

/**
 * The icons: plain line drawings on a 24 by 24 grid, drawn for this project (no third-party artwork), in the colour of
 * the text around them. They are decoration: the name and kind are always written beside them.
 */
export const DRAWINGS: Record<GlyphName, string> = {
  function: "M7 5h4l6 14M11.5 11.2L6 19",
  clock: "M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16zM12 8v4.5l3 2",
  chip: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4",
  bucket: "M5 7a7 2.5 0 0 1 14 0a7 2.5 0 0 1-14 0zM5 7l1.6 11.2a5.5 2 0 0 0 10.8 0L19 7",
  table: "M4 6h16v12H4zM4 10.5h16M4 14.5h16M10 6v12",
  database:
    "M5 6.5a7 2.5 0 0 1 14 0a7 2.5 0 0 1-14 0zM5 6.5v11a7 2.5 0 0 0 14 0v-11M5 12a7 2.5 0 0 0 14 0",
  queue: "M4 7h11M4 12h14M4 17h11M17 5.5l3.5 1.5L17 8.5M20 12.5l-2.5 1.5M17 15.5l3.5 1.5L17 18.5",
  network:
    "M12 5.5a2 2 0 1 0 0 .01zM5.5 17.5a2 2 0 1 0 0 .01zM18.5 17.5a2 2 0 1 0 0 .01zM12 7.5v4M12 11.5l-5 4.5M12 11.5l5 4.5",
  api: "M4 9h14M14 5l4 4l-4 4M20 15H6M10 11l-4 4l4 4",
  shield: "M12 3.5l7 2.5v5.5c0 4.2-3 7.4-7 9c-4-1.600-7-4.800-7-9V6z",
  globe:
    "M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16zM4 12h16M12 4c2.500 2.300 2.500 13.700 0 16M12 4c-2.500 2.300-2.500 13.700 0 16",
  code: "M9 7l-5 5l5 5M15 7l5 5l-5 5M13.500 5l-3 14",
  box: "M12 3.5l7.500 4.200v8.600L12 20.500l-7.500-4.200V7.700zM4.500 7.700L12 12l7.500-4.300M12 12v8.500",
};

export function Glyph({ name, size = 22 }: { name: GlyphName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={DRAWINGS[name]} />
    </svg>
  );
}
