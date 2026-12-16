#!/usr/bin/env bun
/**
 * Generates an Ed25519 signing keypair (or uses an existing `EZZO_LICENSE_PRIVATE_KEY`)
 * and mints a signed `EZZO_ENTERPRISE_LICENSE` JWT for Ezzo Cloud SaaS or Enterprise customers.
 *
 * Usage:
 *   bun scripts/keygen-enterprise-license.ts
 *   bun scripts/keygen-enterprise-license.ts --sub "Acme Corp" --tier enterprise --seats 100 --days 365
 */
import { generateLicenseKeyPair, signEnterpriseLicense } from "../ee/control-plane/src/license";

function readArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1]! : fallback;
}

const sub = readArg("--sub", "ezzo-cloud-saas");
const tier = readArg("--tier", "saas") as "team" | "enterprise" | "saas";
const maxSeats = Number(readArg("--seats", "1000"));
const days = Number(readArg("--days", "365"));

let privateKeyB64 = process.env.EZZO_LICENSE_PRIVATE_KEY;
let publicKeyB64 = process.env.EZZO_LICENSE_PUBLIC_KEY;

if (!privateKeyB64) {
  const pair = await generateLicenseKeyPair();
  privateKeyB64 = pair.privateKeyB64;
  publicKeyB64 = pair.publicKeyB64;
}

const now = Math.floor(Date.now() / 1000);
const token = await signEnterpriseLicense(
  {
    iss: "ezzo-cloud",
    sub,
    tier,
    maxSeats,
    features: ["*"],
    iat: now,
    exp: now + days * 86_400,
  },
  privateKeyB64,
);

console.log("# Keep EZZO_LICENSE_PRIVATE_KEY offline in your password manager (NEVER deploy it)");
if (!process.env.EZZO_LICENSE_PRIVATE_KEY) {
  console.log(`EZZO_LICENSE_PRIVATE_KEY=${privateKeyB64}`);
  console.log(`EZZO_LICENSE_PUBLIC_KEY=${publicKeyB64}`);
}
console.log(`EZZO_ENTERPRISE_LICENSE=${token}`);
