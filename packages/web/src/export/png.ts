export type PngDependencies = {
  createImage?: () => Pick<
    HTMLImageElement,
    "onload" | "onerror" | "src" | "naturalWidth" | "naturalHeight"
  >;
  createCanvas?: () => Pick<HTMLCanvasElement, "width" | "height" | "toBlob"> & {
    getContext(type: "2d"): Pick<CanvasRenderingContext2D, "drawImage"> | null;
  };
};

/** Rasterize a standalone SVG in a browser. Inject factories for DOM-free tests. */
export async function svgToPng(
  svg: string,
  scale: number,
  deps: PngDependencies = {},
): Promise<Blob> {
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError("PNG scale must be positive");
  const image = deps.createImage?.() ?? new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Could not load SVG"));
    // A data URL also works from an offline browser and needs no object URL cleanup.
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.toWellFormed())}`;
  }).finally(() => {
    image.onload = null;
    image.onerror = null;
  });
  const width = Math.ceil(image.naturalWidth * scale);
  const height = Math.ceil(image.naturalHeight * scale);
  if (width <= 0 || height <= 0 || !Number.isFinite(width) || !Number.isFinite(height)) {
    throw new RangeError("Invalid PNG dimensions");
  }
  const canvas = deps.createCanvas?.() ?? document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  if (canvas.width !== width || canvas.height !== height)
    throw new RangeError("Invalid PNG dimensions");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not initialize a 2D canvas");
  context.drawImage(image as CanvasImageSource, 0, 0, width, height);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not encode PNG"));
    }, "image/png");
  });
}
