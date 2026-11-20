/**
 * How SST shortens resource names, and whether a stack's names still carry the stage.
 *
 * SST names a resource `<app>-<stage>-<name>-<8 random characters>`, and shortens it to fit the service's limit
 * (platform/src/components/naming.ts, `prefixName` and `physicalName`):
 *
 *   room = limit - 9 - (suffix length)         the 9 is "-" plus 8 random characters
 *   if len(name) + 1 >= room                   the stage and app are dropped: just `<name>`
 *   else if len(name) + len(stage) + 2 >= room the app is dropped: `<first room-len(name)-1 characters of the
 *                                              stage>-<name>`, so the stage is whole only while
 *                                              len(name) + len(stage) + 1 <= room, and cut after that
 *   else the app is cut to fit and the stage is kept whole: `<app cut>-<stage>-<name>`
 *
 * `name` is the Pulumi name of the child resource: the component's name plus a suffix SST adds (the Lambda of a
 * Function called "Api" is "ApiFunction"), with everything but letters and digits removed.
 *
 * The deploy policy finds a stage's resources by the stage in their names. A name that lost the stage is not
 * matched (the deploy is refused), and a cut stage can match another, shorter stage's patterns. So a stack
 * whose names would lose the stage is refused up front, with the longest name that works.
 *
 * Checked against SST 4.17.2 by deploying a stack and reading real names, and against the platform source of
 * SST 3.17 (`components/component.ts` for the limits, each component for its child names). Kinds not listed use
 * a generous default and say so.
 */

/** A resource SST names, with the length limit of its name and what SST adds after the component's name. */
type NamedChild = {
  /** What follows the component's name in the Pulumi name, e.g. "Function" for `<name>Function`. */
  suffix: string | ((regionLabel: string) => string);
  /** The service's limit on this name, from SST's naming table. */
  limit: number;
  /** Characters SST appends after the random part (an SQS FIFO queue adds ".fifo"). */
  tail?: number;
};

const FUNCTION: NamedChild[] = [
  { suffix: "Function", limit: 64 }, // the Lambda, and its log group
  { suffix: "Role", limit: 64 },
];

/** Site components (Astro, Next.js and the like) share one implementation. */
const SITE: NamedChild[] = [
  { suffix: (region) => `Server${region}Function`, limit: 64 },
  { suffix: (region) => `Server${region}Role`, limit: 64 },
  { suffix: "CloudfrontFunctionResponse", limit: 64 }, // the longest of its CloudFront function names
  { suffix: "KvStore", limit: 64 },
  { suffix: "ImageOptimizerFunction", limit: 64 },
];

/** Used for a kind this table does not know: longer than any named child of the kinds it does. */
const UNKNOWN: NamedChild[] = [{ suffix: "x".repeat(26), limit: 64 }];

const CHILDREN: Record<string, NamedChild[]> = {
  "aws.Function": FUNCTION,
  "aws.Dynamo": [{ suffix: "Table", limit: 255 }],
  "aws.Bucket": [{ suffix: "Bucket", limit: 63 }],
  "aws.Queue": [{ suffix: "Queue", limit: 80, tail: 5 }],
  "aws.SnsTopic": [{ suffix: "Topic", limit: 256 }],
  "aws.ApiGatewayV2": [{ suffix: "", limit: 64 }], // its access-log group is named from the component's own name
  "aws.ApiGatewayV1": [{ suffix: "", limit: 64 }],
  "aws.ApiGatewayWebSocket": [{ suffix: "", limit: 64 }],
  // A Cron's handler is a Function component called "<name>Handler", so its Lambda is "<name>HandlerFunction".
  "aws.Cron": [
    { suffix: "HandlerFunction", limit: 64 },
    { suffix: "TargetRole", limit: 64 },
  ],
  "aws.CronV2": [
    { suffix: "HandlerFunction", limit: 64 },
    { suffix: "TargetRole", limit: 64 },
  ],
  "aws.StepFunctions": [
    { suffix: "StateMachine", limit: 80 },
    { suffix: "Role", limit: 64 },
  ],
  "aws.StaticSite": [
    { suffix: "CloudfrontFunctionResponse", limit: 64 },
    { suffix: "KvStore", limit: 64 },
    { suffix: "AssetsBucket", limit: 63 },
  ],
  "aws.Astro": SITE,
  "aws.Nextjs": SITE,
  "aws.Remix": SITE,
  "aws.SolidStart": SITE,
  "aws.SvelteKit": SITE,
  "aws.TanStackStart": SITE,
  "aws.ReactRouter": SITE,
  "aws.Nuxt": SITE,
  "aws.Analog": SITE,
};

/** Letters and digits only, as SST does before it measures a name. */
const alphanumeric = (text: string): string => text.replace(/[^a-zA-Z0-9]/g, "");

/** "eu-west-1" becomes "Euwest1", the label SST puts in the names of a site's regional resources. */
export const regionLabel = (region: string): string => {
  const text = alphanumeric(region);
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/**
 * Whether SST keeps the whole stage in a resource whose Pulumi name has `nameLength` letters and digits. The
 * stage then sits either after the cut app (`<app>-<stage>-<name>`) or first (`<stage>-<name>`); the policy
 * matches both.
 */
export const stageSurvives = (
  stage: string,
  nameLength: number,
  limit: number,
  tail = 0,
): boolean => nameLength + stage.length + 1 <= limit - 9 - tail;

export type NameProblem = {
  /** The component whose names would lose the stage. */
  component: string;
  kind: string;
  /** The longest component name that keeps the stage for every resource the kind creates. */
  maxNameLength: number;
  /** True when the kind is not in this module's table, so the answer is an estimate. */
  estimated: boolean;
};

/**
 * Components whose resource names would lose the stage under SST's shortening, with the longest name that works.
 * The stage is `[a-z0-9-]` and the region is the stack's, which sets the names of a site's regional resources.
 */
export function namesThatLoseTheStage(
  stage: string,
  region: string,
  components: { name: string; kind: string }[],
): NameProblem[] {
  const problems: NameProblem[] = [];
  const label = regionLabel(region);
  for (const { name, kind } of components) {
    if (!kind.startsWith("aws.")) continue;
    const known = CHILDREN[kind];
    const children = known ?? UNKNOWN;
    const nameLength = alphanumeric(name).length;
    let tightest = Number.POSITIVE_INFINITY;
    let lost = false;
    for (const child of children) {
      const suffix = typeof child.suffix === "function" ? child.suffix(label) : child.suffix;
      const own = nameLength + suffix.length;
      if (!stageSurvives(stage, own, child.limit, child.tail)) lost = true;
      // The largest name length n with n + suffix + stage + 1 <= limit - 9 - tail.
      tightest = Math.min(
        tightest,
        child.limit - 9 - (child.tail ?? 0) - stage.length - 1 - suffix.length,
      );
    }
    if (lost)
      problems.push({
        component: name,
        kind,
        maxNameLength: Math.max(0, tightest),
        estimated: !known,
      });
  }
  return problems;
}

/** Refused: SST would shorten these components' resource names until the stage is gone or cut. */
export class StageLostInNamesError extends Error {
  readonly problems: NameProblem[];
  constructor(stage: string, problems: NameProblem[]) {
    const list = problems
      .map(
        (p) =>
          `${p.component} (${p.kind}, at most ${p.maxNameLength} characters${p.estimated ? ", estimated" : ""})`,
      )
      .join(", ");
    super(
      `SST shortens long resource names and would drop or cut the stage "${stage}" from these, so a role limited to the stage could not deploy them. Shorten the component name: ${list}. Or choose full access.`,
    );
    this.name = "StageLostInNamesError";
    this.problems = problems;
  }
}
