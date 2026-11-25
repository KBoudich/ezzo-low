import { describe, expect, test } from "bun:test";
import { brief, controlOf, unwrap } from "../scripts/provider-controls";

describe("what kind of field a provider argument is", () => {
  test("plain values get a form control", () => {
    expect(controlOf("pulumi.Input<string>").control).toBe("string");
    expect(controlOf("pulumi.Input<number>").control).toBe("number");
    expect(controlOf("pulumi.Input<boolean>").control).toBe("switch");
    expect(controlOf("string").control).toBe("string");
  });

  test("a closed set of strings is a choice, and keeps its options", () => {
    expect(controlOf('pulumi.Input<"Enabled" | "Suspended">')).toEqual({
      control: "select",
      options: ["Enabled", "Suspended"],
    });
  });

  test("an enum from the provider's types is typed as a string", () => {
    expect(controlOf("pulumi.Input<enums.s3.BucketCannedAcl>").control).toBe("string");
  });

  test("a list of strings and a map of strings (tags) are their own controls, however the type file wrapped them", () => {
    expect(controlOf("pulumi.Input<pulumi.Input<string>[]>").control).toBe("stringList");
    expect(controlOf("pulumi.Input<string>[]").control).toBe("stringList");
    // The type files write the map over several lines; once folded it ends in `;`.
    expect(controlOf("{ [key: string]: pulumi.Input<string>; }").control).toBe("stringMap");
    expect(controlOf("pulumi.Input<{ [key: string]: pulumi.Input<string> }>").control).toBe(
      "stringMap",
    );
  });

  test("anything structured is edited as JSON", () => {
    expect(controlOf("pulumi.Input<inputs.s3.BucketV2CorsRule>[]").control).toBe("complex");
    expect(controlOf("pulumi.Input<inputs.dynamodb.TableTtl>").control).toBe("complex");
    expect(controlOf("pulumi.Input<{ [key: string]: pulumi.Input<number> }>").control).toBe(
      "complex",
    );
    expect(controlOf("unknown").control).toBe("complex");
  });

  test("Input and Output wrappers are removed, however deeply nested", () => {
    expect(unwrap("pulumi.Input<pulumi.Output<string>>")).toBe("string");
    expect(unwrap("Input<number>")).toBe("number");
    expect(unwrap("string[]")).toBe("string[]");
  });
});

describe("a description for a list", () => {
  test("is the first sentence, without markdown, and short", () => {
    expect(brief("Provides a [S3 bucket](https://x.y) resource. More text here.")).toBe(
      "Provides a S3 bucket resource.",
    );
    expect(brief("> Note `a` b.")).toBe("Note a b.");
    expect(brief(undefined)).toBe("");
    expect(brief("x".repeat(500)).length).toBeLessThanOrEqual(160);
  });
});
