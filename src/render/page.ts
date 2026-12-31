// Places a diagram on a sheet of paper. The PDF export and its preview both go
// through drawPage, so the preview shows exactly what will be written.
import type { Element } from "../core/element";
import type { RenderCtx } from "../notation/views";
import { type Theme, resolveColor } from "./colors";
import { arrangeDiagram, diagramBounds, drawDiagram } from "./diagram";
import { type FontSpec, type Graphics, type Rect, type TextMeasurer } from "./graphics";

/** Paper sizes in millimetres, portrait: ISO 216 (A, B), ISO 269 (C) and US sizes. */
export const PAPER_GROUPS = {
  a: {
    A0: [841, 1189],
    A1: [594, 841],
    A2: [420, 594],
    A3: [297, 420],
    A4: [210, 297],
    A5: [148, 210],
    A6: [105, 148],
    A7: [74, 105],
    A8: [52, 74],
    A9: [37, 52],
    A10: [26, 37],
  },
  b: {
    B0: [1000, 1414],
    B1: [707, 1000],
    B2: [500, 707],
    B3: [353, 500],
    B4: [250, 353],
    B5: [176, 250],
    B6: [125, 176],
    B7: [88, 125],
    B8: [62, 88],
    B9: [44, 62],
    B10: [31, 44],
  },
  c: {
    C0: [917, 1297],
    C1: [648, 917],
    C2: [458, 648],
    C3: [324, 458],
    C4: [229, 324],
    C5: [162, 229],
    C6: [114, 162],
    C7: [81, 114],
    C8: [57, 81],
    C9: [40, 57],
    C10: [28, 40],
  },
  us: {
    Letter: [215.9, 279.4],
    Legal: [215.9, 355.6],
    Tabloid: [279.4, 431.8],
  },
} as const;

export const PAPERS = { ...PAPER_GROUPS.a, ...PAPER_GROUPS.b, ...PAPER_GROUPS.c, ...PAPER_GROUPS.us };

export type Paper = keyof typeof PAPERS | "custom";
export type Orientation = "auto" | "portrait" | "landscape";

/** Limits of a custom side, in millimetres (the upper one comes from the PDF format). */
export const MIN_SIDE = 20;
export const MAX_SIDE = 5000;

export interface PageOptions {
  paper: Paper;
  /** Sheet used when `paper` is "custom", in millimetres, taken as typed (no rotation). */
  customWidth: number;
  customHeight: number;
  orientation: Orientation;
  /** Millimetres. */
  margin: number;
  /** Writes the diagram name at the top of the page. */
  header: boolean;
  theme: Theme;
}

/** Everything in points (1/72 inch), origin at the top left of the sheet. */
export interface PageLayout {
  width: number;
  height: number;
  margin: number;
  /** Where the diagram's own coordinates (0, 0) land, and their scale. */
  x: number;
  y: number;
  scale: number;
  /** Size factor of the header, 1 from A6 to A4. */
  header: number;
}

const MM = 72 / 25.4;
/** Points per diagram pixel at 100 % (96 pixels per inch, like the screen). */
export const NATURAL_SCALE = 72 / 96;
/** Small diagrams are not blown up beyond this, up to A4; the limit then grows with the sheet. */
const MAX_ZOOM = 1.5;
const HEADER_HEIGHT = 26;
const HEADER_FONT: FontSpec = { family: "Arial", size: 12, bold: true, italic: false };
/** Short sides, in points: the header grows with sheets above A4 and shrinks (down to half) below A6. */
const A4_SIDE = 210 * MM;
const A6_SIDE = 105 * MM;

export function pageLayout(bounds: Rect, o: PageOptions): PageLayout {
  const clamp = (v: number) => Math.min(MAX_SIDE, Math.max(MIN_SIDE, v || 0));
  let [w, h]: readonly number[] = o.paper === "custom" ? [clamp(o.customWidth), clamp(o.customHeight)] : PAPERS[o.paper];
  if (o.paper !== "custom" && (o.orientation === "landscape" || (o.orientation === "auto" && bounds.w > bounds.h))) [w, h] = [h, w];
  const width = w * MM, height = h * MM;
  const side = Math.min(width, height);
  // Whatever the margin, half of the sheet stays available.
  const margin = Math.min(Math.max(0, o.margin) * MM, side / 4);
  const poster = Math.max(1, side / A4_SIDE);
  const header = poster > 1 ? poster : Math.max(0.5, Math.min(1, side / A6_SIDE));
  const top = margin + (o.header ? HEADER_HEIGHT * header : 0);
  const availW = width - margin * 2, availH = height - margin - top;
  const scale = Math.min(availW / Math.max(1, bounds.w), availH / Math.max(1, bounds.h), NATURAL_SCALE * MAX_ZOOM * poster);
  return {
    width,
    height,
    margin,
    header,
    scale,
    x: margin + (availW - bounds.w * scale) / 2 - bounds.x * scale,
    y: top + (availH - bounds.h * scale) / 2 - bounds.y * scale,
  };
}

/** Lays out `diagram` with the page's theme and computes its place on the sheet. */
export function layoutPage(diagram: Element, ctx: Omit<RenderCtx, "g" | "theme">, o: PageOptions): PageLayout {
  arrangeDiagram(diagram, { ...ctx, theme: o.theme });
  return pageLayout(diagramBounds(diagram) ?? { x: 0, y: 0, w: 100, h: 100 }, o);
}

/** Draws a page computed by layoutPage; `g` must be in points. */
export function drawPage(diagram: Element, ctx: Omit<RenderCtx, "g" | "theme">, layout: PageLayout, o: PageOptions, g: Graphics): void {
  g.rect({ x: 0, y: 0, w: layout.width, h: layout.height }, resolveColor("$background", o.theme), null);
  if (o.header && diagram.name) {
    const font = { ...HEADER_FONT, size: HEADER_FONT.size * layout.header };
    const name = ellipsis(String(diagram.name), layout.width - layout.margin * 2, font, ctx.measure);
    g.text(name, layout.margin, layout.margin + font.size / 2, font, resolveColor("$foreground", o.theme));
  }
  g.save();
  g.translate(layout.x, layout.y);
  g.scale(layout.scale);
  drawDiagram(diagram, { ...ctx, theme: o.theme, g });
  g.restore();
}

function ellipsis(text: string, max: number, font: FontSpec, measure: TextMeasurer): string {
  if (measure.width(text, font) <= max) return text;
  let s = text;
  while (s && measure.width(`${s}…`, font) > max) s = s.slice(0, -1);
  return `${s}…`;
}
