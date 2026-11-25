/**
 * What the designer knows about a provider's resources (see scripts/extract-provider.ts). `plain` controls get a
 * form field; the others are edited as JSON.
 */
export type ProviderControl =
  | "string"
  | "number"
  | "switch"
  | "select"
  | "stringList"
  | "stringMap"
  | "complex";

export type ProviderArg = {
  name: string;
  /** The TypeScript type, with Input<> and Output<> removed, shortened. */
  type: string;
  control: ProviderControl;
  options?: string[];
  optional?: boolean;
  deprecated?: boolean;
  description: string;
};

export type ProviderClass = {
  /** `aws.dynamodb.Table` */
  ctor: string;
  description: string;
  args: ProviderArg[];
  /** Properties the resource exposes after it is created (arn, id, ...). */
  outputs: { name: string; type: string }[];
};

/** One line per resource of a provider: what the picker searches. */
export type ProviderIndex = {
  provider: string;
  version: string;
  classes: { ctor: string; description: string }[];
};
