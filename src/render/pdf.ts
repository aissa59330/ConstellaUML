// Vector PDF writer. PdfGraphics implements the same drawing interface as the
// screen, so a page looks like its preview. Text uses the standard PDF fonts
// (every reader has them, nothing to embed); the few characters they lack
// (σ, ⋈…) are drawn as small images.
import { tracePath } from "./canvas";
import { type FontSpec, type Graphics, type HAlign, type Point, type Rect, type StrokeStyle, type TextMeasurer } from "./graphics";

/** Opacity map of a piece of text, placed relative to its left edge and vertical middle. */
export interface TextImage {
  /** Drawn area, in drawing units. */
  box: Rect;
  pixelWidth: number;
  pixelHeight: number;
  /** One byte per pixel, row by row from the top. */
  alpha: Uint8Array;
}

export type TextRasterizer = (text: string, font: FontSpec) => TextImage;

const n = (v: number) => (Math.round(v * 1000) / 1000).toString();

// ---- text encoding (WinAnsi, the encoding of the standard fonts) -----------------------

const WIN_ANSI = new Map<string, number>();
[..."€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ"].forEach((ch, i) => ch !== "\0" && WIN_ANSI.set(ch, 0x80 + i));

function winAnsi(ch: string): number | undefined {
  const c = ch.codePointAt(0)!;
  if (c < 0x20) return 0x20;
  if (c < 0x7f || (c >= 0xa0 && c <= 0xff)) return c;
  return WIN_ANSI.get(ch);
}

/** Splits text into runs the standard fonts can or cannot write. */
function textRuns(s: string): { text: string; codes: number[] | null }[] {
  const runs: { text: string; codes: number[] | null }[] = [];
  for (const ch of s) {
    const code = winAnsi(ch);
    const last = runs[runs.length - 1];
    if (last && (last.codes !== null) === (code !== undefined)) {
      last.text += ch;
      if (code !== undefined) last.codes!.push(code);
    } else runs.push({ text: ch, codes: code === undefined ? null : [code] });
  }
  return runs;
}

const hex = (codes: Iterable<number>) => `<${[...codes].map((c) => c.toString(16).padStart(2, "0")).join("")}>`;

function utf16(s: string): string {
  const bytes = [0xfe, 0xff];
  for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i) >> 8, s.charCodeAt(i) & 0xff);
  return hex(bytes);
}

// ---- fonts and colors --------------------------------------------------------------------

/** Standard font closest to a family, and the screen font with the same widths. */
function standardFont(f: FontSpec): { name: string; reference: string } {
  const suffix = (italic: string) => (f.bold || f.italic ? `-${f.bold ? "Bold" : ""}${f.italic ? italic : ""}` : "");
  if (/courier|mono|consol|code/i.test(f.family)) return { name: `Courier${suffix("Oblique")}`, reference: "Courier New" };
  if (/times|georgia|garamond|cambria|serif/i.test(f.family) && !/sans/i.test(f.family)) return { name: `Times${suffix("Italic") || "-Roman"}`, reference: "Times New Roman" };
  return { name: `Helvetica${suffix("Oblique")}`, reference: "Arial" };
}

function rgb(color: string): [number, number, number] {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
  const parts = short ? short.slice(1).map((h) => h + h) : long?.slice(1);
  return parts ? (parts.map((h) => parseInt(h, 16)) as [number, number, number]) : [0, 0, 0];
}

const colorOps = (color: string) =>
  rgb(color)
    .map((c) => n(c / 255))
    .join(" ");

// ---- document --------------------------------------------------------------------------------

type Stream = { dict: string; data: Uint8Array };

const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

async function deflate(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export class PdfDocument {
  private pages: { width: number; height: number; g: PdfGraphics }[] = [];
  private fonts = new Map<string, string>();
  private images: { color: string; image: TextImage }[] = [];
  private imageKeys = new Map<string, number>();

  constructor(
    readonly measurer: TextMeasurer,
    private title = "",
    private rasterize?: TextRasterizer,
  ) {}

  /** Adds a page (size in points, 1/72 inch) and returns its drawing surface: origin at the top left. */
  addPage(width: number, height: number): PdfGraphics {
    const g = new PdfGraphics(this, height);
    this.pages.push({ width, height, g });
    return g;
  }

  /** Resource name of a standard font. */
  font(name: string): string {
    let id = this.fonts.get(name);
    if (!id) this.fonts.set(name, (id = `F${this.fonts.size + 1}`));
    return id;
  }

  /** Resource name and position of an image of `text`, or null when text cannot be rasterized (tests, CLI). */
  textImage(text: string, font: FontSpec, color: string): { name: string; box: Rect } | null {
    if (!this.rasterize) return null;
    const key = JSON.stringify([text, font, color]);
    let i = this.imageKeys.get(key);
    if (i === undefined) {
      i = this.images.push({ color, image: this.rasterize(text, font) }) - 1;
      this.imageKeys.set(key, i);
    }
    return { name: `I${i + 1}`, box: this.images[i].image.box };
  }

  async toBytes(): Promise<Uint8Array> {
    const objects: (string | Stream)[] = [];
    const add = (o: string | Stream) => objects.push(o); // returns the object number
    const stream = async (dict: string, data: Uint8Array): Promise<Stream> => {
      const packed = await deflate(data);
      return { dict: `${dict}${packed ? " /Filter /FlateDecode" : ""}`, data: packed ?? data };
    };
    const catalog = add(""), pageTree = add(""), resources = add(""); // filled in below

    const fonts = [...this.fonts].map(([name, id]) => `/${id} ${add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`)} 0 R`);
    const images: string[] = [];
    for (const [i, { color, image }] of this.images.entries()) {
      const mask = add(await stream(`/Type /XObject /Subtype /Image /Width ${image.pixelWidth} /Height ${image.pixelHeight} /ColorSpace /DeviceGray /BitsPerComponent 8`, image.alpha));
      // A single pixel of the text color, cut out by the opacity map.
      images.push(`/I${i + 1} ${add({ dict: `/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask ${mask} 0 R`, data: Uint8Array.from(rgb(color)) })} 0 R`);
    }
    const kids: number[] = [];
    for (const p of this.pages) {
      const contents = add(await stream("", latin1(p.g.content())));
      kids.push(add(`<< /Type /Page /Parent ${pageTree} 0 R /MediaBox [0 0 ${n(p.width)} ${n(p.height)}] /Resources ${resources} 0 R /Contents ${contents} 0 R >>`));
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pageTree} 0 R >>`;
    objects[pageTree - 1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] >>`;
    objects[resources - 1] = `<< /ExtGState << /Shadow << /ca 0.12 >> /Opaque << /ca 1 >> >> /Font << ${fonts.join(" ")} >> /XObject << ${images.join(" ")} >> >>`;
    const info = add(`<< /Title ${utf16(this.title)} /Producer (ConstellaUML) >>`);

    const chunks: Uint8Array[] = [];
    let size = 0;
    const push = (data: Uint8Array | string) => {
      const bytes = typeof data === "string" ? latin1(data) : data;
      chunks.push(bytes);
      size += bytes.length;
    };
    push("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n");
    const offsets: number[] = [];
    objects.forEach((o, i) => {
      offsets.push(size);
      push(`${i + 1} 0 obj\n`);
      if (typeof o === "string") push(o);
      else {
        push(`<< ${o.dict} /Length ${o.data.length} >>\nstream\n`);
        push(o.data);
        push("\nendstream");
      }
      push("\nendobj\n");
    });
    const xref = size;
    push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
    push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

    const out = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

/** Distance of the control points that make a Bézier curve follow a quarter circle. */
const ARC = 0.5523;

export class PdfGraphics implements Graphics {
  private ops: string[] = [];
  private depth = 0;
  private shadow = false;

  constructor(
    private doc: PdfDocument,
    height: number,
  ) {
    // PDF pages grow upwards from the bottom left; flip them once for all.
    this.ops.push(`1 0 0 -1 0 ${n(height)} cm`);
  }

  content(): string {
    return [...this.ops, ...Array<string>(this.depth).fill("Q")].join("\n");
  }

  width(text: string, font: FontSpec): number {
    return this.doc.measurer.width(text, font);
  }

  save(): void {
    this.ops.push("q");
    this.depth++;
  }

  restore(): void {
    if (this.depth === 0) return;
    this.ops.push("Q");
    this.depth--;
  }

  translate(x: number, y: number): void {
    this.ops.push(`1 0 0 1 ${n(x)} ${n(y)} cm`);
  }

  scale(s: number): void {
    // More digits than coordinates: an error here grows with the distance.
    this.ops.push(`${s.toFixed(6)} 0 0 ${s.toFixed(6)} 0 0 cm`);
  }

  setShadow(on: boolean): void {
    this.shadow = on;
  }

  private paint(path: (dx: number, dy: number) => string, fill: string | null, stroke: StrokeStyle | null, shadow = this.shadow): void {
    const filled = !!fill && fill !== "transparent";
    // Same translucent offset copy as the SVG export.
    if (filled && shadow) this.ops.push(`/Shadow gs 0 0 0 rg ${path(2, 2)} f /Opaque gs`);
    if (filled) this.ops.push(`${colorOps(fill)} rg`);
    if (stroke) this.ops.push(`${colorOps(stroke.color)} RG ${n(stroke.width ?? 1)} w [${(stroke.dash ?? []).map(n).join(" ")}] 0 d`);
    if (filled || stroke) this.ops.push(`${path(0, 0)} ${filled && stroke ? "B" : filled ? "f" : "S"}`);
  }

  rect(r: Rect, fill: string | null, stroke: StrokeStyle | null, radius = 0): void {
    const rad = Math.min(radius, r.w / 2, r.h / 2);
    this.paint((dx, dy) => (rad > 0 ? roundedPath(r.x + dx, r.y + dy, r.w, r.h, rad, rad) : `${n(r.x + dx)} ${n(r.y + dy)} ${n(r.w)} ${n(r.h)} re`), fill, stroke);
  }

  ellipse(r: Rect, fill: string | null, stroke: StrokeStyle | null): void {
    this.paint((dx, dy) => roundedPath(r.x + dx, r.y + dy, r.w, r.h, r.w / 2, r.h / 2), fill, stroke);
  }

  polygon(pts: Point[], fill: string | null, stroke: StrokeStyle | null): void {
    if (!pts.length) return;
    this.paint(() => `${pts.map((p, i) => `${n(p.x)} ${n(p.y)} ${i ? "l" : "m"}`).join(" ")} h`, fill, stroke, false);
  }

  polyline(pts: Point[], stroke: StrokeStyle, mode: "straight" | "rounded" | "curve" = "straight"): void {
    if (!pts.length) return;
    const d: string[] = [];
    let x0 = 0, y0 = 0;
    const at = (x: number, y: number) => ([x0, y0] = [x, y]);
    tracePath(
      pts,
      mode,
      (x, y) => (d.push(`${n(x)} ${n(y)} m`), at(x, y)),
      (x, y) => (d.push(`${n(x)} ${n(y)} l`), at(x, y)),
      // PDF only has cubic curves: raise the quadratic one.
      (cx, cy, x, y) => (d.push(`${n(x0 + (2 / 3) * (cx - x0))} ${n(y0 + (2 / 3) * (cy - y0))} ${n(x + (2 / 3) * (cx - x))} ${n(y + (2 / 3) * (cy - y))} ${n(x)} ${n(y)} c`), at(x, y)),
    );
    this.paint(() => d.join(" "), null, stroke);
  }

  text(s: string, x: number, y: number, font: FontSpec, color: string, align: HAlign = "left", underline = false): void {
    if (!s || color === "transparent") return;
    const total = this.width(s, font);
    const left = align === "center" ? x - total / 2 : align === "right" ? x - total : x;
    const { name, reference } = standardFont(font);
    // `y` is the middle of the line; the baseline sits about a third of the size below.
    const baseline = y + font.size * 0.347;
    this.ops.push(`${colorOps(color)} rg`);
    let at = left;
    for (const run of textRuns(s)) {
      const w = this.width(run.text, font);
      const image = run.codes ? null : this.doc.textImage(run.text, font, color);
      if (image) {
        const b = image.box;
        this.ops.push(`q ${n(b.w)} 0 0 ${n(-b.h)} ${n(at + b.x)} ${n(y + b.y + b.h)} cm /${image.name} Do Q`);
      } else {
        const codes = run.codes ?? [...run.text].map(() => 0x3f);
        // Stretch the standard font to the width the layout was computed with.
        const natural = this.width(run.text, { ...font, family: reference });
        const stretch = natural > 0 && run.codes ? Math.max(50, Math.min(200, (100 * w) / natural)) : 100;
        this.ops.push(`BT /${this.doc.font(name)} ${n(font.size)} Tf ${n(stretch)} Tz 1 0 0 -1 ${n(at)} ${n(baseline)} Tm ${hex(codes)} Tj ET`);
      }
      at += w;
    }
    if (underline) this.ops.push(`${n(left)} ${n(y + font.size / 2 - 1)} ${n(total)} 1 re f`);
  }
}

function roundedPath(x: number, y: number, w: number, h: number, rx: number, ry: number): string {
  const kx = rx * (1 - ARC), ky = ry * (1 - ARC);
  const r = x + w, b = y + h;
  const c = (...v: number[]) => `${v.map(n).join(" ")} c`;
  return [
    `${n(x + rx)} ${n(y)} m ${n(r - rx)} ${n(y)} l`,
    c(r - kx, y, r, y + ky, r, y + ry),
    `${n(r)} ${n(b - ry)} l`,
    c(r, b - ky, r - kx, b, r - rx, b),
    `${n(x + rx)} ${n(b)} l`,
    c(x + kx, b, x, b - ky, x, b - ry),
    `${n(x)} ${n(y + ry)} l`,
    c(x, y + ky, x + kx, y, x + rx, y),
    "h",
  ].join(" ");
}
