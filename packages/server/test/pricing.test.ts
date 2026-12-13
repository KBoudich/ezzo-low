import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPricingService, distillAwsOffer } from "../src/pricing";

describe("pricing service", () => {
  test("distills AWS Lambda bulk offer JSON into compact SKU rates", () => {
    const rates = distillAwsOffer("AWSLambda", {
      products: {
        SKU1: { attributes: { group: "AWS-Lambda-Requests", usagetype: "EU-Request" } },
        SKU2: { attributes: { group: "AWS-Lambda-Duration", usagetype: "EU-Lambda-GB-Second" } },
        SKU3: {
          attributes: { group: "AWS-Lambda-Duration-ARM", usagetype: "EU-Lambda-GB-Second-ARM" },
        },
      },
      terms: {
        OnDemand: {
          SKU1: { t1: { priceDimensions: { d1: { pricePerUnit: { USD: "0.0000002" } } } } },
          SKU2: { t1: { priceDimensions: { d1: { pricePerUnit: { USD: "0.0000166667" } } } } },
          SKU3: { t1: { priceDimensions: { d1: { pricePerUnit: { USD: "0.0000133334" } } } } },
        },
      },
    });
    expect(rates["aws.lambda.reqPerMillion"]).toBe(0.2);
    expect(rates["aws.lambda.gbSec.x86_64"]).toBe(0.0000166667);
    expect(rates["aws.lambda.gbSec.arm64"]).toBe(0.0000133334);
  });

  test("caches live AWS pricing on disk and falls back gracefully when offline", async () => {
    const home = mkdtempSync(join(tmpdir(), "ezzo-pricing-"));
    try {
      let calls = 0;
      const mockFetch = (async (url: string | URL | Request) => {
        calls++;
        const u = String(url);
        if (u.includes("AWSLambda")) {
          return new Response(
            JSON.stringify({
              products: {
                S1: { attributes: { group: "AWS-Lambda-Requests", usagetype: "Request" } },
              },
              terms: {
                OnDemand: {
                  S1: { t1: { priceDimensions: { d1: { pricePerUnit: { USD: "0.00000022" } } } } },
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response("offline", { status: 503 });
      }) as typeof fetch;

      const svc = createPricingService({ homeDir: home, fetch: mockFetch });
      const first = await svc.forRegion("eu-west-1");
      expect(first.awsSource).toBe("live-api");
      expect(first.rates["aws.lambda.reqPerMillion"]).toBe(0.22);

      // Second call hits disk cache for AWSLambda
      const callsAfterFirst = calls;
      const second = await svc.forRegion("eu-west-1");
      expect(second.rates["aws.lambda.reqPerMillion"]).toBe(0.22);
      // Only the 3 failed services are retried; AWSLambda is served from cache
      expect(calls - callsAfterFirst).toBe(3);

      // Pure offline fallback returns bundled snapshot
      const offlineSvc = createPricingService({
        homeDir: join(home, "empty"),
        fetch: (async () => {
          throw new Error("network down");
        }) as unknown as typeof fetch,
      });
      const fallback = await offlineSvc.forRegion("us-east-1");
      expect(fallback.awsSource).toBe("bundled-snapshot");
      expect(fallback.rates["aws.lambda.reqPerMillion"]).toBeGreaterThan(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
