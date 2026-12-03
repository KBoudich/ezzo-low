import type { EdgeKind } from "@ezzo-low/graph";

/** Which form control edits a prop. "complex" needs a nested form or JSON; "code-only" cannot be set from the canvas. */
export type Control =
  | "text"
  | "number"
  | "switch"
  | "select"
  | "duration"
  | "size"
  | "link"
  | "code-only"
  | "complex";

export type Prop = {
  name: string;
  optional: boolean;
  /** The TypeScript type as written in SST, unwrapped from Input<>. */
  type: string;
  control: Control;
  options?: string[];
  description?: string;
  default?: string;
  deprecated?: boolean;
};

export type Component = {
  /** e.g. "aws.Function" */
  kind: string;
  /** The expression after `new`, e.g. "sst.aws.Function" */
  ctor: string;
  /** Can be the target of a `link`. */
  linkable: boolean;
  description?: string;
  props: Prop[];
  /** Public methods, e.g. `route`, `subscribe`. */
  methods: string[];
  /** SST marks the whole component deprecated. */
  deprecated?: true;
  /** Methods SST marks deprecated (they are also in `methods`). */
  deprecatedMethods?: string[];
};

/**
 * How a connection between two components is written in code.
 * - "inline-array": an identifier inside an array prop of the source (`link: [bucket]`)
 * - "inline-arn":   `<prop>: target.arn` inside the source's args; at most one per source
 * - "call":         a separate statement, `source.<method>(...args, target.arn)`
 * - "inline-env":   `environment: { <env>: target.url }` inside the source's args
 * - "inline-ref":   `<prop>: target` inside the source's args, e.g. `vpc: vpc`
 *
 * A "call" with `named` takes a name first: `topic.subscribe("Name", target.arn)`.
 */
export type ConnectionRule =
  | { kind: EdgeKind; syntax: "inline-array"; prop: string; to: string[] | "*" }
  | { kind: EdgeKind; syntax: "inline-arn"; prop: string; to: string[] }
  | {
      kind: EdgeKind;
      syntax: "call";
      method: string;
      argProp?: string;
      named?: boolean;
      inlineWorker?: boolean;
      single?: boolean;
      targetForm?: "url" | "component";
      to: string[];
    }
  | { kind: EdgeKind; syntax: "inline-ref"; prop: string; to: string[] }
  | { kind: EdgeKind; syntax: "inline-handler"; prop: string; to: string[] }
  | { kind: EdgeKind; syntax: "inline-env"; prop: string; env: string; to: string[] };
