// Places a diagram on a sheet of paper. The PDF export and its preview both go
// through drawPage, so the preview shows exactly what will be written.
import type { Element } from "../core/element";
import type { RenderCtx } from "../notation/views";
import { type Theme, resolveColor } from "./colors";
import { arrangeDiagram, diagramBounds, drawDiagram } from "./diagram";
import { type FontSpec, type Graphics, type Rect, type TextMeasurer } from "./graphics";

/** Paper sizes in millimetres, portrait. */
export const PAPERS = {
  A5: [148, 210],
  A4: [210, 297],
  A3: [297, 420],
  A2: [420, 594],
  Letter: [215.9, 279.4],
} as const;

export type Paper = keyof typeof PAPERS | "custom";
export type Orientation = "auto" | "portrait" | "landscape";

/** Limits of a custom side, in millimetres (the upper one comes from the PDF format). */
export const MIN_SIDE = 50;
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
}

const MM = 72 / 25.4;
/** Points per diagram pixel at 100 % (96 pixels per inch, like the screen). */
export const NATURAL_SCALE = 72 / 96;
/** Small diagrams are not blown up beyond this. */
const MAX_ZOOM = 1.5;
const HEADER_HEIGHT = 26;
const HEADER_FONT: FontSpec = { family: "Arial", size: 12, bold: true, italic: false };

export function pageLayout(bounds: Rect, o: PageOptions): PageLayout {
  const clamp = (v: number) => Math.min(MAX_SIDE, Math.max(MIN_SIDE, v || 0));
  let [w, h]: readonly number[] = o.paper === "custom" ? [clamp(o.customWidth), clamp(o.customHeight)] : PAPERS[o.paper];
  if (o.paper !== "custom" && (o.orientation === "landscape" || (o.orientation === "auto" && bounds.w > bounds.h))) [w, h] = [h, w];
  const width = w * MM, height = h * MM;
  // Whatever the margin, half of the sheet stays available.
  const margin = Math.min(Math.max(0, o.margin) * MM, Math.min(width, height) / 4);
  const top = margin + (o.header ? HEADER_HEIGHT : 0);
  const availW = width - margin * 2, availH = height - margin - top;
  const scale = Math.min(availW / Math.max(1, bounds.w), availH / Math.max(1, bounds.h), NATURAL_SCALE * MAX_ZOOM);
  return {
    width,
    height,
    margin,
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
    const name = ellipsis(String(diagram.name), layout.width - layout.margin * 2, ctx.measure);
    g.text(name, layout.margin, layout.margin + HEADER_FONT.size / 2, HEADER_FONT, resolveColor("$foreground", o.theme));
  }
  g.save();
  g.translate(layout.x, layout.y);
  g.scale(layout.scale);
  drawDiagram(diagram, { ...ctx, theme: o.theme, g });
  g.restore();
}

function ellipsis(text: string, max: number, measure: TextMeasurer): string {
  if (measure.width(text, HEADER_FONT) <= max) return text;
  let s = text;
  while (s && measure.width(`${s}…`, HEADER_FONT) > max) s = s.slice(0, -1);
  return `${s}…`;
}
