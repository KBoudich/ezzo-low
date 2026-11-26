import { expect, test } from "bun:test";
import { downloadBlob, downloadText } from "../src/export/download";
import { type PngDependencies, svgToPng } from "../src/export/png";

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="7"><text>&amp; 👋</text></svg>';

function fakeImage(error = false, naturalWidth = 10, naturalHeight = 7) {
  const image: ReturnType<NonNullable<PngDependencies["createImage"]>> = {
    onload: null,
    onerror: null,
    naturalWidth,
    naturalHeight,
    get src() {
      return source;
    },
    set src(value) {
      source = value;
      const target = this as HTMLImageElement;
      if (error) this.onerror?.call(target, new Event("error"));
      else this.onload?.call(target, new Event("load"));
    },
  };
  let source = "";
  return image;
}

function fakeCanvas(blob: Blob | null, context = true) {
  const draws: unknown[][] = [];
  const canvas: ReturnType<NonNullable<PngDependencies["createCanvas"]>> = {
    width: 0,
    height: 0,
    getContext(type) {
      expect(type).toBe("2d");
      return context
        ? {
            drawImage(...args: unknown[]) {
              draws.push(args);
            },
          }
        : null;
    },
    toBlob(callback, type) {
      expect(type).toBe("image/png");
      callback(blob);
    },
  };
  return { canvas, draws };
}

test("PNG loads the SVG as a data URL and encodes the scaled canvas", async () => {
  const image = fakeImage();
  const png = new Blob(["encoded"], { type: "image/png" });
  const { canvas, draws } = fakeCanvas(png);
  expect(await svgToPng(svg, 1.5, { createImage: () => image, createCanvas: () => canvas })).toBe(
    png,
  );
  expect(decodeURIComponent(image.src)).toBe(`data:image/svg+xml;charset=utf-8,${svg}`);
  expect([canvas.width, canvas.height]).toEqual([15, 11]);
  expect(draws).toEqual([[image, 0, 0, 15, 11]]);
  expect(image.onload).toBeNull();
  expect(image.onerror).toBeNull();
});

test("PNG rejects load errors, invalid scales, and zero-size images", async () => {
  const image = fakeImage(true);
  await expect(svgToPng(svg, 1, { createImage: () => image })).rejects.toThrow(
    "Could not load SVG",
  );
  expect(image.onerror).toBeNull();
  await expect(svgToPng(svg, Infinity)).rejects.toThrow(RangeError);
  await expect(svgToPng(svg, 1, { createImage: () => fakeImage(false, 0) })).rejects.toThrow(
    "Invalid PNG dimensions",
  );
});

test("PNG rejects when the canvas has no context or cannot encode", async () => {
  const noContext = fakeCanvas(null, false);
  await expect(
    svgToPng(svg, 1, {
      createImage: () => fakeImage(),
      createCanvas: () => noContext.canvas,
    }),
  ).rejects.toThrow("Could not initialize a 2D canvas");
  const noBlob = fakeCanvas(null);
  await expect(
    svgToPng(svg, 1, {
      createImage: () => fakeImage(),
      createCanvas: () => noBlob.canvas,
    }),
  ).rejects.toThrow("Could not encode PNG");
});

test("text downloads use the requested filename and MIME type and clean up the object URL", async () => {
  const captured: Blob[] = [];
  const revocations: string[] = [];
  const queue: (() => void)[] = [];
  const clicks: { href: string; download: string }[] = [];
  const anchor = {
    href: "",
    download: "",
    click() {
      clicks.push({ href: this.href, download: this.download });
    },
  };
  downloadText("diagram.svg", svg, "image/svg+xml", {
    createAnchor: () => anchor,
    createObjectURL: (blob) => {
      captured.push(blob);
      return "blob:test";
    },
    revokeObjectURL: (url) => revocations.push(url),
    defer: (cleanup) => queue.push(cleanup),
  });
  expect(clicks).toEqual([{ href: "blob:test", download: "diagram.svg" }]);
  expect(captured[0]?.type).toBe("image/svg+xml");
  expect(await captured[0]?.text()).toBe(svg);
  expect(revocations).toEqual([]);
  queue[0]?.();
  expect(revocations).toEqual(["blob:test"]);
});

test("blob downloads schedule cleanup even when the click throws", () => {
  const blob = new Blob(["bytes"]);
  const revoked: string[] = [];
  expect(() =>
    downloadBlob("file", blob, {
      createAnchor: () => ({
        href: "",
        download: "",
        click() {
          throw new Error("click failed");
        },
      }),
      createObjectURL: (actual) => {
        expect(actual).toBe(blob);
        return "blob:test";
      },
      revokeObjectURL: (url) => revoked.push(url),
      defer: (cleanup) => cleanup(),
    }),
  ).toThrow("click failed");
  expect(revoked).toEqual(["blob:test"]);
});
