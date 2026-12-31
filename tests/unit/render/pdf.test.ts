import { inflateSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import type { Element } from "../../../src/core/element";
import { Repository } from "../../../src/core/repository";
import { buildAllDemos } from "../../../src/dev/demos";
import { newProject } from "../../../src/io/mdj";
import { approxMeasurer } from "../../../src/render/graphics";
import { PAPERS, PAPER_GROUPS, type PageOptions, type Paper, drawPage, layoutPage, pageLayout } from "../../../src/render/page";
import { PdfDocument, type TextRasterizer } from "../../../src/render/pdf";

const A4: PageOptions = { paper: "A4", customWidth: 100, customHeight: 80, orientation: "auto", margin: 10, header: true, theme: "light" };
const mm = (v: number) => (v * 72) / 25.4;
const wide = { x: -50, y: 30, w: 2000, h: 500 };
const tall = { x: 0, y: 0, w: 500, h: 2000 };

describe("page layout", () => {
  it("uses the chosen paper and turns it to suit the diagram", () => {
    const size = (o: Partial<PageOptions>, b = wide) => {
      const l = pageLayout(b, { ...A4, ...o });
      return [l.width, l.height].map((v) => Math.round((v / 72) * 25.4));
    };
    expect(size({})).toEqual([297, 210]);
    expect(size({}, tall)).toEqual([210, 297]);
    expect(size({ orientation: "portrait" })).toEqual([210, 297]);
    expect(size({ orientation: "landscape" }, tall)).toEqual([297, 210]);
    expect(size({ paper: "A3" })).toEqual([420, 297]);
  });

  it("takes a custom size as typed and keeps it within the PDF limits", () => {
    const l = pageLayout(tall, { ...A4, paper: "custom" });
    expect([l.width, l.height]).toEqual([mm(100), mm(80)]);
    expect(pageLayout(tall, { ...A4, paper: "custom", customWidth: NaN, customHeight: 1e9 })).toMatchObject({ width: mm(20), height: mm(5000) });
  });

  it("keeps the diagram inside the margins, whatever its size and position", () => {
    for (const b of [wide, tall, { x: 5, y: 5, w: 40, h: 30 }, { x: 0, y: 0, w: 0, h: 0 }])
      for (const paper of [...(Object.keys(PAPERS) as Paper[]), "custom"] as Paper[])
        for (const margin of [0, 10, 40]) {
          const l = pageLayout(b, { ...A4, paper, margin });
          const e = 1e-6;
          expect(l.scale).toBeGreaterThan(0);
          expect(l.x + b.x * l.scale).toBeGreaterThanOrEqual(l.margin - e);
          expect(l.y + b.y * l.scale).toBeGreaterThanOrEqual(l.margin - e);
          expect(l.x + (b.x + b.w) * l.scale).toBeLessThanOrEqual(l.width - l.margin + e);
          expect(l.y + (b.y + b.h) * l.scale).toBeLessThanOrEqual(l.height - l.margin + e);
        }
  });

  it("offers every paper size of EXP-004, with consistent dimensions", () => {
    const series = (l: string) => Array.from({ length: 11 }, (_, i) => `${l}${i}`);
    expect(Object.keys(PAPERS)).toEqual([...series("A"), ...series("B"), ...series("C"), "Letter", "Legal", "Tabloid"]);
    for (const g of [PAPER_GROUPS.a, PAPER_GROUPS.b, PAPER_GROUPS.c]) {
      const sizes = Object.values(g) as (readonly [number, number])[];
      // Each ISO size is the previous one cut in half, rounded down to the millimetre.
      for (let i = 1; i < sizes.length; i++) {
        expect(sizes[i][1]).toBe(sizes[i - 1][0]);
        expect(Math.abs(sizes[i][0] - sizes[i - 1][1] / 2)).toBeLessThanOrEqual(1);
      }
    }
  });

  it("fills posters like an A4 page: diagram and header grow with the sheet", () => {
    const b = { x: 0, y: 0, w: 300, h: 200 };
    const a4 = pageLayout(b, A4), a0 = pageLayout(b, { ...A4, paper: "A0" });
    expect(a0.scale / a4.scale).toBeCloseTo(a0.height / a4.height, 1);
    expect(a0.header).toBeCloseTo(841 / 210);
  });

  it("keeps room for the diagram under the header on tiny sheets", () => {
    for (const orientation of ["portrait", "landscape"] as const) {
      const l = pageLayout(tall, { ...A4, paper: "A10", orientation, margin: 40 });
      expect(tall.h * l.scale).toBeGreaterThan(l.height / 4);
    }
    expect(pageLayout(tall, A4).header).toBe(1);
  });

  it("does not blow up small diagrams, and gives large ones more room on larger paper", () => {
    expect(pageLayout({ x: 0, y: 0, w: 40, h: 30 }, A4).scale).toBeCloseTo(0.75 * 1.5);
    expect(pageLayout(wide, { ...A4, paper: "A3" }).scale).toBeGreaterThan(pageLayout(wide, A4).scale);
  });
});

/** Checks the cross-reference table, then returns the objects with their streams unpacked. */
function readPdf(bytes: Uint8Array): string[] {
  const raw = Buffer.from(bytes);
  const s = raw.toString("latin1");
  expect(s.startsWith("%PDF-1.4\n")).toBe(true);
  expect(s.endsWith("%%EOF\n")).toBe(true);
  const xref = Number(/startxref\n(\d+)\n/.exec(s)![1]);
  expect(s.slice(xref, xref + 5)).toBe("xref\n");
  const offsets = [...s.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  return offsets.map((at, i) => {
    const head = `${i + 1} 0 obj\n`;
    expect(s.slice(at, at + head.length)).toBe(head);
    const m = /\/Length (\d+) >>\nstream\n/.exec(s.slice(at, s.indexOf("endobj", at)));
    if (!m) return s.slice(at, s.indexOf("endobj", at));
    const start = at + m.index + m[0].length;
    const data = raw.subarray(start, start + Number(m[1]));
    expect(s.slice(start + data.length, start + data.length + 10)).toBe("\nendstream");
    const dict = s.slice(at, start);
    return dict + (dict.includes("FlateDecode") ? inflateSync(data) : data).toString("latin1");
  });
}

const shown = (objects: string[]) => objects.flatMap((o) => [...o.matchAll(/<([0-9a-f]+)> Tj/g)].map((m) => Buffer.from(m[1], "hex").toString("latin1")));

describe("PDF writer", () => {
  let repo: Repository;
  let diagrams: Element[];
  beforeAll(() => {
    repo = new Repository();
    repo.load(newProject());
    diagrams = Object.values(buildAllDemos(repo, repo.root!.ownedElements[0]));
  });

  it("writes one page per diagram, for every diagram type", async () => {
    const ctx = { repo, measure: approxMeasurer };
    const doc = new PdfDocument(approxMeasurer, "Projet été");
    for (const d of diagrams) {
      const l = layoutPage(d, ctx, A4);
      drawPage(d, ctx, l, A4, doc.addPage(l.width, l.height));
    }
    const objects = readPdf(await doc.toBytes());
    expect(diagrams.length).toBeGreaterThan(10);
    expect(objects.filter((o) => o.includes("/Type /Page "))).toHaveLength(diagrams.length);
    expect(objects.some((o) => o.includes(`/Count ${diagrams.length} `))).toBe(true);
    const text = shown(objects).join("\n");
    for (const d of diagrams) expect(text).toContain(d.name.slice(0, 8));
    for (const o of objects) {
      expect(o).not.toMatch(/NaN|undefined|Infinity/);
      expect(o.match(/\bq\b/g)?.length ?? 0).toBe(o.match(/\bQ\b/g)?.length ?? 0);
    }
  });

  const font = { family: "Arial", size: 13, bold: false, italic: false };

  it("keeps accents as text and draws unsupported characters as images", async () => {
    const calls: string[] = [];
    const rasterize: TextRasterizer = (text) => (calls.push(text), { box: { x: 0, y: -5, w: 10, h: 10 }, pixelWidth: 2, pixelHeight: 2, alpha: new Uint8Array([0, 255, 255, 0]) });
    const doc = new PdfDocument(approxMeasurer, "", rasterize);
    const g = doc.addPage(200, 200);
    g.text("σ âge ≥ 18 (été) €", 10, 10, font, "#ff0000");
    g.text("σ", 10, 40, font, "#ff0000");
    const objects = readPdf(await doc.toBytes());
    expect(shown(objects)).toEqual([" âge ", " 18 (été) \x80"]);
    expect(calls).toEqual(["σ", "≥"]); // the second σ is reused
    expect(objects.filter((o) => o.includes("/SMask"))).toHaveLength(2);
  });

  it("falls back to « ? » when nothing can rasterize", async () => {
    const doc = new PdfDocument(approxMeasurer);
    doc.addPage(200, 200).text("a ⋈ b", 10, 10, font, "#000000");
    expect(shown(readPdf(await doc.toBytes()))).toEqual(["a ", "?", " b"]);
  });

  it("picks the closest standard font", async () => {
    const doc = new PdfDocument(approxMeasurer);
    const g = doc.addPage(200, 200);
    g.text("a", 0, 0, { ...font, bold: true, italic: true }, "#000000");
    g.text("a", 0, 0, { ...font, family: "Times New Roman" }, "#000000");
    g.text("a", 0, 0, { ...font, family: "Courier New", bold: true }, "#000000");
    g.text("a", 0, 0, { ...font, family: "PT Sans Serif" }, "#000000");
    const names = readPdf(await doc.toBytes()).flatMap((o) => /\/BaseFont \/([\w-]+)/.exec(o)?.[1] ?? []);
    expect(names).toEqual(["Helvetica-BoldOblique", "Times-Roman", "Courier-Bold", "Helvetica"]);
  });
});
