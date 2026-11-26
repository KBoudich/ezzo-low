import { describe, expect, test } from "bun:test";
import {
  classifyFile,
  type DataUrlReader,
  MAX_DRAWIO_BYTES,
  MAX_IMAGE_BYTES,
  readFileAsDataUrl,
} from "../src/import/files";

function fakeReader(mode: "ok" | "error" | "abort" | "non-string" | "throw", payload?: string) {
  let seenBlob: Blob | undefined;
  const reader: DataUrlReader = {
    onload: null,
    onerror: null,
    onabort: null,
    result: null,
    error: null,
    readAsDataURL(blob: Blob) {
      seenBlob = blob;
      if (mode === "throw") {
        throw new Error("sync read failure");
      }
      const target = this as unknown as FileReader;
      if (mode === "ok") {
        this.result = payload ?? "data:image/png;base64,iVBORw0KGgo=";
        this.onload?.call(target, new Event("load") as ProgressEvent<FileReader>);
      } else if (mode === "non-string") {
        this.result = new ArrayBuffer(4);
        this.onload?.call(target, new Event("load") as ProgressEvent<FileReader>);
      } else if (mode === "abort") {
        this.onabort?.call(target, new Event("abort") as ProgressEvent<FileReader>);
      } else {
        this.error = payload ? ({ message: payload } as DOMException) : null;
        this.onerror?.call(target, new Event("error") as ProgressEvent<FileReader>);
      }
    },
  };
  return { reader, getSeenBlob: () => seenBlob };
}

describe("classifyFile", () => {
  test("accepts PNG, JPG/JPEG, and WebP images up to 8 MB", () => {
    expect(classifyFile({ name: "arch.png", type: "image/png", size: 1024 })).toEqual({
      kind: "image",
    });
    expect(classifyFile({ name: "PHOTO.JPG", type: "IMAGE/JPEG", size: MAX_IMAGE_BYTES })).toEqual({
      kind: "image",
    });
    expect(
      classifyFile({ name: "whiteboard.jpeg", type: "image/jpeg; charset=binary", size: 512 }),
    ).toEqual({ kind: "image" });
    expect(classifyFile({ name: "diagram.webp", type: "image/webp", size: 2048 })).toEqual({
      kind: "image",
    });
    // Clipboard paste without a filename extension still resolves from a valid MIME type.
    expect(classifyFile({ name: "clipboard", type: "image/png", size: 512 })).toEqual({
      kind: "image",
    });
  });

  test("rejects images over 8 MB", () => {
    const res = classifyFile({
      name: "huge.png",
      type: "image/png",
      size: MAX_IMAGE_BYTES + 1,
    });
    expect(res.kind).toBe("unsupported");
    expect(res.error).toContain("8 MB");
  });

  test("accepts .drawio and .xml files up to 5 MB", () => {
    expect(classifyFile({ name: "stack.drawio", type: "", size: 4096 })).toEqual({
      kind: "drawio",
    });
    expect(
      classifyFile({
        name: "stack.drawio",
        type: "application/octet-stream",
        size: MAX_DRAWIO_BYTES,
      }),
    ).toEqual({ kind: "drawio" });
    expect(
      classifyFile({ name: "stack.drawio", type: "application/vnd.jgraph.mxfile", size: 1024 }),
    ).toEqual({ kind: "drawio" });
    expect(classifyFile({ name: "stack.drawio.xml", type: "application/xml", size: 1024 })).toEqual(
      { kind: "drawio" },
    );
    expect(
      classifyFile({ name: "diagram.xml", type: "text/xml; charset=utf-8", size: 1024 }),
    ).toEqual({ kind: "drawio" });
  });

  test("rejects .drawio and .xml files over 5 MB", () => {
    const drawioTooBig = classifyFile({
      name: "huge.drawio",
      type: "application/xml",
      size: MAX_DRAWIO_BYTES + 1,
    });
    expect(drawioTooBig.kind).toBe("unsupported");
    expect(drawioTooBig.error).toContain("5 MB");

    const xmlTooBig = classifyFile({
      name: "huge.xml",
      type: "text/xml",
      size: MAX_DRAWIO_BYTES + 1,
    });
    expect(xmlTooBig.kind).toBe("unsupported");
    expect(xmlTooBig.error).toContain("5 MB");
  });

  test("recognizes PDF files as kind 'pdf' without error", () => {
    expect(
      classifyFile({ name: "architecture.pdf", type: "application/pdf", size: 50_000 }),
    ).toEqual({ kind: "pdf" });
    expect(classifyFile({ name: "ARCHITECTURE.PDF", type: "", size: 1200 })).toEqual({
      kind: "pdf",
    });
  });

  test("returns an error when filename extension and MIME type disagree", () => {
    const mismatches = [
      { name: "diagram.png", type: "image/jpeg", size: 100 },
      { name: "diagram.jpg", type: "image/png", size: 100 },
      { name: "diagram.png", type: "application/xml", size: 100 },
      { name: "diagram.drawio", type: "image/png", size: 100 },
      { name: "diagram.xml", type: "image/webp", size: 100 },
      { name: "diagram.pdf", type: "image/png", size: 100 },
      { name: "diagram.txt", type: "image/png", size: 100 },
      { name: "diagram.png", type: "text/plain", size: 100 },
      { name: "diagram.png", type: "application/octet-stream", size: 100 },
      { name: "../../evil.png\0.txt", type: "image/png", size: 100 },
    ];

    for (const file of mismatches) {
      const res = classifyFile(file);
      expect(res.kind).toBe("unsupported");
      expect(res.error).toMatch(/does not match/i);
    }
  });

  test("rejects unsupported formats, empty files, and malformed metadata without throwing", () => {
    const badInputs = [
      { name: "vector.svg", type: "image/svg+xml", size: 500 },
      { name: "anim.gif", type: "image/gif", size: 500 },
      { name: "archive.zip", type: "application/zip", size: 500 },
      { name: "notes.txt", type: "", size: 500 },
      { name: "no-extension", type: "", size: 500 },
      { name: "empty.png", type: "image/png", size: 0 },
      { name: "negative.png", type: "image/png", size: -10 },
      { name: "nan.png", type: "image/png", size: Number.NaN },
      { name: "inf.png", type: "image/png", size: Number.POSITIVE_INFINITY },
      null as unknown as { name: string; type: string; size: number },
    ];

    for (const input of badInputs) {
      const res = classifyFile(input);
      expect(res.kind).toBe("unsupported");
      expect(res.error).toBeDefined();
    }
  });
});

describe("readFileAsDataUrl", () => {
  test("reads a Blob via an injected reader and clears event handlers afterward", async () => {
    const blob = new Blob(["hello"], { type: "image/png" });
    const { reader, getSeenBlob } = fakeReader("ok", "data:image/png;base64,aGVsbG8=");

    const url = await readFileAsDataUrl(blob, { createReader: () => reader });
    expect(url).toBe("data:image/png;base64,aGVsbG8=");
    expect(getSeenBlob()).toBe(blob);
    expect(reader.onload).toBeNull();
    expect(reader.onerror).toBeNull();
    expect(reader.onabort).toBeNull();
  });

  test("rejects cleanly on reader error, abort, non-data-URL result, or synchronous throw", async () => {
    const blob = new Blob(["x"], { type: "image/png" });

    const errWithMsg = fakeReader("error", "disk read failed");
    await expect(
      readFileAsDataUrl(blob, { createReader: () => errWithMsg.reader }),
    ).rejects.toThrow("disk read failed");
    expect(errWithMsg.reader.onerror).toBeNull();

    const errDefault = fakeReader("error");
    await expect(
      readFileAsDataUrl(blob, { createReader: () => errDefault.reader }),
    ).rejects.toThrow("Could not read file as data URL.");

    const aborted = fakeReader("abort");
    await expect(readFileAsDataUrl(blob, { createReader: () => aborted.reader })).rejects.toThrow(
      "aborted",
    );

    const nonString = fakeReader("non-string");
    await expect(readFileAsDataUrl(blob, { createReader: () => nonString.reader })).rejects.toThrow(
      "did not produce a data URL",
    );

    const syncThrow = fakeReader("throw");
    await expect(readFileAsDataUrl(blob, { createReader: () => syncThrow.reader })).rejects.toThrow(
      "sync read failure",
    );
  });

  test("falls back to Blob arrayBuffer encoding when FileReader is unavailable in Bun", async () => {
    const pngBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
    const dataUrl = await readFileAsDataUrl(pngBlob);
    expect(dataUrl).toBe("data:image/png;base64,iVBORw==");

    const untyped = new Blob(["abc"]);
    expect(await readFileAsDataUrl(untyped)).toBe("data:application/octet-stream;base64,YWJj");
  });

  test("rejects non-Blob runtime inputs with a TypeError", async () => {
    await expect(readFileAsDataUrl("not-a-blob" as unknown as Blob)).rejects.toThrow(TypeError);
  });
});
