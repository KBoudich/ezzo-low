/**
 * Dropped-file classification and data-URL reading for diagram import.
 *
 * File names and MIME types from the OS/browser are untrusted and must agree
 * whenever both are present.
 */

import { MAX_DRAWIO_BYTES } from "./drawio";

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export { MAX_DRAWIO_BYTES };

export type FileDescriptor = {
  name: string;
  type: string;
  size: number;
};

export type FileClassification = {
  kind: "image" | "drawio" | "pdf" | "unsupported";
  error?: string;
};

type SpecificFormat = "png" | "jpeg" | "webp" | "drawio" | "xml" | "pdf";

const EXT_TO_FORMAT: Readonly<Record<string, SpecificFormat>> = {
  png: "png",
  jpg: "jpeg",
  jpeg: "jpeg",
  webp: "webp",
  drawio: "drawio",
  xml: "xml",
  pdf: "pdf",
};

const MIME_TO_FORMAT: Readonly<Record<string, SpecificFormat>> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
  "application/xml": "xml",
  "text/xml": "xml",
  "application/vnd.jgraph.mxfile": "drawio",
  "application/pdf": "pdf",
};

function extractExtension(name: string): string {
  const base = name.trim().replace(/^.*[/\\]/, "");
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

function normalizeMime(type: string): string {
  const semi = type.indexOf(";");
  const main = semi === -1 ? type : type.slice(0, semi);
  return main.trim().toLowerCase();
}

function formatsMatch(
  extFormat: SpecificFormat,
  mime: string,
  mimeFormat?: SpecificFormat,
): boolean {
  if (extFormat === "drawio") {
    // Browsers often report `.drawio` files as generic XML or octet-stream.
    return mimeFormat === "drawio" || mimeFormat === "xml" || mime === "application/octet-stream";
  }
  if (extFormat === "xml") {
    return mimeFormat === "xml" || mimeFormat === "drawio";
  }
  return mimeFormat === extFormat;
}

function kindOf(format: SpecificFormat): "image" | "drawio" | "pdf" {
  if (format === "png" || format === "jpeg" || format === "webp") return "image";
  if (format === "pdf") return "pdf";
  return "drawio";
}

/**
 * Decide what kind of dropped file this is from both its filename extension and
 * MIME type, enforcing format agreement and size limits. Never throws.
 */
export function classifyFile(file: FileDescriptor): FileClassification {
  if (!file || typeof file !== "object") {
    return { kind: "unsupported", error: "Missing file metadata." };
  }

  const name = typeof file.name === "string" ? file.name : "";
  const mime = typeof file.type === "string" ? normalizeMime(file.type) : "";
  const size = typeof file.size === "number" ? file.size : Number.NaN;

  if (!Number.isFinite(size) || size < 0) {
    return { kind: "unsupported", error: "Invalid file size." };
  }
  if (size === 0) {
    return { kind: "unsupported", error: "File is empty." };
  }

  const ext = extractExtension(name);
  const extFormat = ext && Object.hasOwn(EXT_TO_FORMAT, ext) ? EXT_TO_FORMAT[ext] : undefined;
  const mimeFormat = mime && Object.hasOwn(MIME_TO_FORMAT, mime) ? MIME_TO_FORMAT[mime] : undefined;

  let resolved: SpecificFormat | undefined;

  if (ext && mime) {
    if (!extFormat && !mimeFormat) {
      return {
        kind: "unsupported",
        error: `Unsupported file type (.${ext}, ${mime}). Expected PNG, JPG, WebP, .drawio, .xml, or PDF.`,
      };
    }
    if (!extFormat || !formatsMatch(extFormat, mime, mimeFormat)) {
      return {
        kind: "unsupported",
        error: `File name extension (.${ext}) does not match MIME type (${mime}).`,
      };
    }
    resolved = extFormat;
  } else if (ext) {
    if (!extFormat) {
      return {
        kind: "unsupported",
        error: `Unsupported file extension (.${ext}). Expected PNG, JPG, WebP, .drawio, .xml, or PDF.`,
      };
    }
    resolved = extFormat;
  } else if (mime) {
    if (!mimeFormat) {
      return {
        kind: "unsupported",
        error: `Unsupported MIME type (${mime}). Expected PNG, JPG, WebP, .drawio, .xml, or PDF.`,
      };
    }
    resolved = mimeFormat;
  } else {
    return {
      kind: "unsupported",
      error: "Cannot determine file type: both filename extension and MIME type are missing.",
    };
  }

  const kind = kindOf(resolved);

  if (kind === "image" && size > MAX_IMAGE_BYTES) {
    return {
      kind: "unsupported",
      error: `Image file exceeds the 8 MB limit (${MAX_IMAGE_BYTES} bytes).`,
    };
  }

  if (kind === "drawio" && size > MAX_DRAWIO_BYTES) {
    return {
      kind: "unsupported",
      error: `draw.io file exceeds the 5 MB limit (${MAX_DRAWIO_BYTES} bytes).`,
    };
  }

  // PDFs are recognized and returned as `kind: "pdf"` so the caller can decide how to handle them.
  return { kind };
}

export type DataUrlReader = Pick<
  FileReader,
  "onload" | "onerror" | "onabort" | "result" | "error" | "readAsDataURL"
>;

export type ReadFileDependencies = {
  createReader?: () => DataUrlReader;
};

function bytesToBase64(bytes: Uint8Array): string {
  // Chunk `String.fromCharCode` to avoid overflowing the JS argument stack on multi-MB images.
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Read a `Blob` or `File` as a `data:` URL. Accepts an injectable `FileReader`
 * factory so unit tests can exercise the reader path without a browser DOM.
 */
export async function readFileAsDataUrl(
  file: Blob,
  deps: ReadFileDependencies = {},
): Promise<string> {
  if (!(file instanceof Blob)) {
    throw new TypeError("Expected a Blob or File.");
  }

  if (deps.createReader || typeof FileReader === "function") {
    const reader = deps.createReader ? deps.createReader() : new FileReader();
    return new Promise<string>((resolve, reject) => {
      const cleanup = () => {
        reader.onload = null;
        reader.onerror = null;
        reader.onabort = null;
      };
      reader.onload = () => {
        const result = reader.result;
        cleanup();
        if (typeof result === "string" && result.startsWith("data:")) {
          resolve(result);
        } else {
          reject(new Error("FileReader did not produce a data URL."));
        }
      };
      reader.onerror = () => {
        const message = reader.error?.message || "Could not read file as data URL.";
        cleanup();
        reject(new Error(message));
      };
      reader.onabort = () => {
        cleanup();
        reject(new Error("File read was aborted."));
      };
      try {
        reader.readAsDataURL(file);
      } catch (err) {
        cleanup();
        reject(err instanceof Error ? err : new Error("Could not start reading file."));
      }
    });
  }

  // Fallback for DOM-free runtimes (such as Bun) when no FileReader factory is injected.
  const buffer = await file.arrayBuffer();
  const mime = file.type ? file.type : "application/octet-stream";
  return `data:${mime};base64,${bytesToBase64(new Uint8Array(buffer))}`;
}

/**
 * A copy of a picture small enough to keep in the conversation: at most `max` pixels on the long side, as a JPEG.
 * The full picture is only ever sent to the reading model; this is what the history shows. Resolves to nothing if
 * the browser cannot decode it, so a failure here never stops an import.
 */
export async function shrinkImage(dataUrl: string, max = 1000): Promise<string | undefined> {
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.6, 0.4]) {
      const out = canvas.toDataURL("image/jpeg", quality);
      if (out.length <= 500 * 1024) return out;
    }
    return undefined;
  } catch {
    return undefined;
  }
}
