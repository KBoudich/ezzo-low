/** Why the cloud buttons in Dev stage are off, in the order the person can fix it. */
export function blockedReason(s: {
  profile: string;
  hasIdentity: boolean;
  confirmed: boolean;
  running: boolean;
}): string | undefined {
  if (s.running) return "A run is in progress. Wait for it, or cancel it below.";
  if (!s.profile) return "Choose an AWS profile in step 1 to enable Deploy and Remove.";
  if (!s.hasIdentity) return "Press Check account in step 1 to enable Deploy and Remove.";
  if (!s.confirmed) return "Type the account id in step 1 to enable Deploy and Remove.";
  return undefined;
}
