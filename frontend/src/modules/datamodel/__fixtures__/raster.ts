import { vi } from "vitest";
import { replaceMethod } from "../../../test/replace";

/**
 * jsdom cannot decode images or rasterise: a stand-in Image that "loads" and a 2D context that records the draw.
 * `blobs` are what successive toBlob calls hand back (null = the browser refused that canvas size); after them,
 * every call encodes a small PNG. Call inside a test: the canvas methods are put back when the test finishes.
 */
export function fakeRaster(blobs: (Blob | null)[] = []) {
  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    decoding = "";
    set src(_v: string) { setTimeout(() => this.onload?.(), 0); }
  }
  vi.stubGlobal("Image", FakeImage);
  const sizes: [number, number][] = [];
  const ctx = { drawImage: vi.fn(), imageSmoothingQuality: "" };
  replaceMethod(HTMLCanvasElement.prototype, "getContext", function (this: HTMLCanvasElement) {
    sizes.push([this.width, this.height]);
    return ctx as unknown as CanvasRenderingContext2D;
  } as unknown as HTMLCanvasElement["getContext"]);
  let i = 0;
  replaceMethod(HTMLCanvasElement.prototype, "toBlob", (cb: BlobCallback) => {
    const next = i < blobs.length ? blobs[i] : new Blob(["\x89PNG"], { type: "image/png" });
    i += 1;
    cb(next);
  });
  return { ctx, sizes };
}

/**
 * Object URLs and anchor clicks for a download (jsdom has neither): records every saved file name with its blob and
 * every revoked URL. The exporter revokes 1.5 s after a download, so a test waits for `revoked` before it ends.
 */
export function fakeDownloads() {
  const saved: { name: string; blob: Blob }[] = [];
  const revoked: string[] = [];
  let last: Blob | null = null;
  let n = 0;
  replaceMethod(URL, "createObjectURL", (b: Blob | MediaSource) => {
    last = b as Blob;
    n += 1;
    return `blob:x-${n}`;
  });
  replaceMethod(URL, "revokeObjectURL", (u: string) => { revoked.push(u); });
  replaceMethod(HTMLAnchorElement.prototype, "click", function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, blob: last! });
  });
  return { saved, revoked };
}
