import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  defaultRateBundle,
  mergeRateCards,
  type RateBundle,
  type RateCard,
} from "@ezzo-low/finops";

/** Strictly validated AWS region format to prevent path traversal or SSRF. */
export const AWS_REGION = /^[a-z]{2}-[a-z]+-\d$/;

/** Lightweight AWS services whose regional bulk JSON is small enough to fetch on demand. */
export const LIVE_AWS_SERVICES = [
  "AWSLambda",
  "AmazonApiGateway",
  "AmazonDynamoDB",
  "AWSQueueService",
] as const;
export type LiveAwsService = (typeof LIVE_AWS_SERVICES)[number];

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

type AwsBulkOffer = {
  products?: Record<
    string,
    {
      sku?: string;
      productFamily?: string;
      attributes?: Record<string, string>;
    }
  >;
  terms?: {
    OnDemand?: Record<
      string,
      Record<
        string,
        {
          priceDimensions?: Record<
            string,
            {
              unit?: string;
              pricePerUnit?: { USD?: string };
              beginRange?: string;
              description?: string;
            }
          >;
        }
      >
    >;
  };
};

function firstUsdPrice(offer: AwsBulkOffer, sku: string): number | undefined {
  const onDemand = offer.terms?.OnDemand?.[sku];
  if (!onDemand) return undefined;
  for (const term of Object.values(onDemand)) {
    for (const dim of Object.values(term.priceDimensions ?? {})) {
      const usd = Number(dim.pricePerUnit?.USD);
      if (Number.isFinite(usd) && usd > 0) return usd;
    }
  }
  return undefined;
}

/**
 * Distills a raw AWS Price List Bulk API regional JSON document into our compact SKU rate keys.
 * Only extracts rates that parse cleanly as positive USD numbers; missing SKUs fall back to the
 * regional baseline bundle.
 */
export function distillAwsOffer(
  service: LiveAwsService,
  offer: AwsBulkOffer,
): Record<string, number> {
  const rates: Record<string, number> = {};
  const products = offer.products ?? {};
  for (const [sku, prod] of Object.entries(products)) {
    const attr = prod.attributes ?? {};
    const group = attr.group ?? "";
    const usagetype = attr.usagetype ?? "";
    const price = firstUsdPrice(offer, sku);
    if (price === undefined) continue;

    if (service === "AWSLambda") {
      if (group === "AWS-Lambda-Requests" && !usagetype.includes("ARM")) {
        rates["aws.lambda.reqPerMillion"] = Number((price * 1_000_000).toPrecision(6));
      } else if (group === "AWS-Lambda-Duration" && !usagetype.includes("ARM")) {
        rates["aws.lambda.gbSec.x86_64"] = price;
      } else if (
        group === "AWS-Lambda-Duration-ARM" ||
        (group === "AWS-Lambda-Duration" && usagetype.includes("ARM"))
      ) {
        rates["aws.lambda.gbSec.arm64"] = price;
      }
    } else if (service === "AmazonApiGateway") {
      if (usagetype.includes("ApiGatewayHttpRequest")) {
        rates["aws.apigw.httpPerMillion"] = Number((price * 1_000_000).toPrecision(6));
      } else if (usagetype.includes("ApiGatewayRequest") && !usagetype.includes("Http")) {
        rates["aws.apigw.restPerMillion"] = Number((price * 1_000_000).toPrecision(6));
      }
    } else if (service === "AmazonDynamoDB") {
      if (usagetype.includes("ReadRequestUnits")) {
        rates["aws.dynamo.readPerMillion"] = Number((price * 1_000_000).toPrecision(6));
      } else if (usagetype.includes("WriteRequestUnits")) {
        rates["aws.dynamo.writePerMillion"] = Number((price * 1_000_000).toPrecision(6));
      } else if (usagetype.includes("TimedStorage-ByteHrs")) {
        rates["aws.dynamo.storageGbMo"] = price;
      }
    } else if (service === "AWSQueueService") {
      if (usagetype.includes("Requests-Tier1") || usagetype.includes("Requests-RBP")) {
        rates["aws.sqs.reqPerMillion"] = Number((price * 1_000_000).toPrecision(6));
      }
    }
  }
  return rates;
}

export function awsOfferUrl(service: LiveAwsService, region: string): string {
  return `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/${service}/current/${region}/index.json`;
}

export type PricingService = {
  /** Returns a merged RateBundle for `region`, using disk cache or live AWS Bulk API with graceful offline fallback. */
  forRegion: (region: string, opts?: { refresh?: boolean }) => Promise<RateBundle>;
};

export function createPricingService(opts: {
  homeDir: string;
  fetch?: typeof fetch;
  now?: () => number;
}): PricingService {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const cacheDir = (region: string) => join(opts.homeDir, "cache", "pricing", "aws", region);

  async function readCached(
    region: string,
    service: LiveAwsService,
  ): Promise<RateCard | undefined> {
    try {
      const raw = await readFile(join(cacheDir(region), `${service}.json`), "utf8");
      const card = JSON.parse(raw) as RateCard;
      const age = now() - Date.parse(card.fetchedAt);
      if (Number.isFinite(age) && age >= 0 && age < CACHE_TTL_MS && card.rates) {
        return card;
      }
    } catch {
      // Cache miss or invalid JSON
    }
    return undefined;
  }

  async function fetchService(
    region: string,
    service: LiveAwsService,
  ): Promise<RateCard | undefined> {
    const url = awsOfferUrl(service, region);
    try {
      const res = await doFetch(url, { signal: AbortSignal.timeout(8_000) });
      if (!res.ok) return undefined;
      const offer = (await res.json()) as AwsBulkOffer;
      const rates = distillAwsOffer(service, offer);
      if (Object.keys(rates).length === 0) return undefined;
      const card: RateCard = {
        provider: "aws",
        service,
        region,
        currency: "USD",
        fetchedAt: new Date(now()).toISOString(),
        source: "live-api",
        sourceUrl: url,
        rates,
      };
      await mkdir(cacheDir(region), { recursive: true });
      await writeFile(join(cacheDir(region), `${service}.json`), JSON.stringify(card, null, 2));
      return card;
    } catch {
      return undefined;
    }
  }

  return {
    async forRegion(rawRegion: string, callOpts?: { refresh?: boolean }): Promise<RateBundle> {
      const region = AWS_REGION.test(rawRegion) ? rawRegion : "eu-west-1";
      const base = defaultRateBundle(region);
      const cards: RateCard[] = [];
      await Promise.all(
        LIVE_AWS_SERVICES.map(async (service) => {
          const cached = callOpts?.refresh ? undefined : await readCached(region, service);
          if (cached) {
            cards.push(cached);
            return;
          }
          const live = await fetchService(region, service);
          if (live) cards.push(live);
        }),
      );
      return mergeRateCards(base, cards);
    },
  };
}
