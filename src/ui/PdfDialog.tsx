// File ▸ Export PDF: paper, orientation, margin… next to a live preview of the page.
import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { MAX_SIDE, MIN_SIDE, type Orientation, PAPERS, PAPER_GROUPS, type PageOptions, type Paper } from "../render/page";
import { allDiagrams, exportPdf, previewPage } from "./exporting";
import { t } from "./i18n";
import { Icon } from "./icons";
import { Modal } from "./Modal";
import * as s from "./store";

const STORAGE_KEY = "constella.pdfOptions";
// Paper is white: the light theme is the default whatever the interface uses.
const DEFAULTS: PageOptions = { paper: "A4", customWidth: 210, customHeight: 297, orientation: "auto", margin: 10, header: true, theme: "light" };

function savedOptions(): PageOptions {
  try {
    const o = { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<PageOptions>) };
    return o.paper === "custom" || o.paper in PAPERS ? o : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

const validSide = (v: number) => v >= MIN_SIDE && v <= MAX_SIDE;

export function PdfDialog() {
  const close = () => s.setDialog(null);
  const [opts, setOpts] = createSignal(savedOptions());
  const patch = (p: Partial<PageOptions>) => {
    const next = { ...opts(), ...p };
    setOpts(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const [range, setRange] = createSignal<"current" | "all">("current");
  const [index, setIndex] = createSignal(0);
  const current = s.activeDiagram();
  // No blank pages for diagrams nothing was drawn in.
  const all = allDiagrams().filter((d) => d.ownedViews?.length);
  const pages = () => (range() === "all" ? all : current ? [current] : []);

  // The fields keep what is typed; only valid sizes reach the options.
  const [size, setSize] = createSignal({ w: opts().customWidth, h: opts().customHeight });
  const typeSize = (p: { w?: number; h?: number }) => {
    setSize({ ...size(), ...p });
    if (sizeOk()) patch({ customWidth: size().w, customHeight: size().h });
  };
  const sizeOk = () => validSide(size().w) && validSide(size().h);
  const invalid = () => opts().paper === "custom" && !sizeOk();
  const choosePaper = (paper: Paper) => {
    patch({ paper });
    if (paper === "custom") setSize({ w: opts().customWidth, h: opts().customHeight });
  };

  let box!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  const [area, setArea] = createSignal({ w: 0, h: 0 });
  const [scale, setScale] = createSignal(1);
  onMount(() => {
    const observer = new ResizeObserver(() => setArea({ w: box.clientWidth - 24, h: box.clientHeight - 24 }));
    observer.observe(box);
    onCleanup(() => observer.disconnect());
  });
  createEffect(() => {
    const d = pages()[index()];
    if (d && area().w > 0 && area().h > 0) setScale(previewPage(canvas, d, opts(), area().w, area().h));
  });

  const [busy, setBusy] = createSignal(false);
  const run = async () => {
    setBusy(true);
    try {
      await exportPdf(pages(), opts());
    } catch (e) {
      s.reportError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t("pdf.title")} onClose={close} width={820}>
      <div class="pdf-dialog">
        <div class="form-grid">
          <label for="pdf-range">{t("export.range")}</label>
          <select
            id="pdf-range"
            value={range()}
            onChange={(e) => {
              const next = e.currentTarget.value as "current" | "all";
              // Keep showing the same diagram when the others join it.
              setIndex(next === "all" ? Math.max(0, all.findIndex((d) => d === current)) : 0);
              setRange(next);
            }}
          >
            <option value="current">{t("export.current")}</option>
            <option value="all">{t("export.all")}</option>
          </select>
          <label for="pdf-paper">{t("pdf.paper")}</label>
          <select id="pdf-paper" value={opts().paper} onChange={(e) => choosePaper(e.currentTarget.value as Paper)}>
            <option value="custom">{t("pdf.custom")}</option>
            <For each={Object.entries(PAPER_GROUPS)}>
              {([group, papers]) => (
                <optgroup label={t(`pdf.papers.${group}`)}>
                  <For each={Object.entries(papers)}>
                    {([name, [w, h]]) => (
                      <option value={name}>
                        {name} ({w} × {h} mm)
                      </option>
                    )}
                  </For>
                </optgroup>
              )}
            </For>
          </select>
          <Show
            when={opts().paper === "custom"}
            fallback={
              <>
                <label>{t("pdf.orientation")}</label>
                <div class="segmented">
                  <For each={["auto", "portrait", "landscape"] as Orientation[]}>
                    {(o) => (
                      <button classList={{ on: opts().orientation === o }} aria-pressed={opts().orientation === o} onClick={() => patch({ orientation: o })}>
                        {t(`pdf.${o}`)}
                      </button>
                    )}
                  </For>
                </div>
              </>
            }
          >
            <label>{t("pdf.size")}</label>
            <div class="inline-controls">
              <input type="number" min={MIN_SIDE} max={MAX_SIDE} aria-label={t("pdf.width")} value={size().w} onInput={(e) => typeSize({ w: e.currentTarget.valueAsNumber })} />
              ×
              <input type="number" min={MIN_SIDE} max={MAX_SIDE} aria-label={t("pdf.height")} value={size().h} onInput={(e) => typeSize({ h: e.currentTarget.valueAsNumber })} />
            </div>
            <Show when={invalid()}>
              <span />
              <span class="pdf-note warning" role="alert">
                {t("pdf.sizeError", { min: MIN_SIDE, max: MAX_SIDE })}
              </span>
            </Show>
          </Show>
          <label for="pdf-margin">{t("export.margin")}</label>
          <div class="inline-controls">
            <input id="pdf-margin" type="range" min="0" max="40" value={opts().margin} onInput={(e) => patch({ margin: Number(e.currentTarget.value) })} />
            <span class="mono">{opts().margin} mm</span>
          </div>
          <label>{t("export.theme")}</label>
          <div class="segmented">
            <button classList={{ on: opts().theme === "light" }} onClick={() => patch({ theme: "light" })}>
              <Icon name="sun" />
            </button>
            <button classList={{ on: opts().theme === "dark" }} onClick={() => patch({ theme: "dark" })}>
              <Icon name="moon" />
            </button>
          </div>
          <label class="flag pdf-wide">
            <input type="checkbox" checked={opts().header} onChange={(e) => patch({ header: e.currentTarget.checked })} />
            {t("pdf.header")}
          </label>
        </div>
        <div class="pdf-preview">
          <div class="pdf-preview-area" ref={box}>
            <canvas ref={canvas} role="img" aria-label={t("pdf.preview")} />
          </div>
          <div class="pdf-preview-bar">
            <Show when={pages().length > 1}>
              <button class="icon-button" aria-label={t("pdf.previous")} title={t("pdf.previous")} disabled={index() === 0} onClick={() => setIndex(index() - 1)}>
                <Icon name="chevronLeft" />
              </button>
              <span>{t("pdf.page", { n: index() + 1, total: pages().length })}</span>
              <button class="icon-button" aria-label={t("pdf.next")} title={t("pdf.next")} disabled={index() >= pages().length - 1} onClick={() => setIndex(index() + 1)}>
                <Icon name="chevronRight" />
              </button>
              <span class="spacer" />
            </Show>
            <span>{t("pdf.scale", { n: Math.round(scale() * 100) })}</span>
          </div>
          <Show when={scale() < 0.5}>
            <div class="pdf-note warning">{t("pdf.small")}</div>
          </Show>
        </div>
      </div>
      <footer class="modal-footer">
        <span class="spacer" />
        <button class="button" onClick={close}>
          {t("dialog.close")}
        </button>
        <button class="button primary" disabled={busy() || invalid() || !pages().length} onClick={run}>
          {t("export.export")}
        </button>
      </footer>
    </Modal>
  );
}
