import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import {
  generateLicenseKeyPair,
  signEnterpriseLicense,
  verifyEnterpriseLicense,
} from "../src/license";
import { MemoryControlPlaneStore } from "../src/store";

describe("Option A: Ed25519 EZZO_ENTERPRISE_LICENSE Gate", () => {
  test("verifies valid signed license and rejects tampered or expired tokens", async () => {
    const keys = await generateLicenseKeyPair();
    const now = Math.floor(Date.now() / 1000);

    const valid = await signEnterpriseLicense(
      {
        iss: "ezzo-cloud",
        sub: "Acme Corp",
        tier: "enterprise",
        maxSeats: 50,
        features: ["*"],
        iat: now - 60,
        exp: now + 3600,
      },
      keys.privateKeyB64,
    );

    const ok = await verifyEnterpriseLicense(valid, keys.publicKeyB64, now);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.claims.sub).toBe("Acme Corp");
      expect(ok.claims.tier).toBe("enterprise");
    }

    // Tampered payload rejected
    const [h, , s] = valid.split(".");
    const tampered = `${h}.${btoa(JSON.stringify({ iss: "ezzo-cloud", sub: "Hacker", tier: "saas", maxSeats: 99999, features: ["*"], iat: now, exp: now + 999999 }))}.${s}`;
    const badSig = await verifyEnterpriseLicense(tampered, keys.publicKeyB64, now);
    expect(badSig.ok).toBe(false);

    // Expired license rejected
    const expired = await verifyEnterpriseLicense(valid, keys.publicKeyB64, now + 7200);
    expect(expired.ok).toBe(false);
  });

  test("blocks /rpc/* with 402 when license enforcement is on and key is missing, unlocks when valid", async () => {
    const roomKeys = await generateRoomSigningKeyPair();
    const licKeys = await generateLicenseKeyPair();
    const store = new MemoryControlPlaneStore();
    const rooms: RoomBroadcaster = { async broadcast() {}, async evict() {} };

    // 1. Unlicensed production app -> /health stays 200 (unlicensed), /rpc/* returns 402
    const unlicensedApp = createControlPlaneApp({
      store,
      roomSigningKey: roomKeys.privateKey,
      rooms,
      license: { enforce: true, publicKeyB64: licKeys.publicKeyB64 },
      resolveActor: async () => ({ userId: "u_1", name: "Alice" }),
    });

    const healthRes = await unlicensedApp.request("/health");
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { license: { mode: string } };
    expect(healthJson.license.mode).toBe("unlicensed");

    const blockedRes = await unlicensedApp.request("/rpc/orgs/bootstrap", { method: "POST" });
    expect(blockedRes.status).toBe(402);
    const blockedJson = (await blockedRes.json()) as { code: string };
    expect(blockedJson.code).toBe("LICENSE_REQUIRED");

    // 2. Licensed production app -> /rpc/* unlocks
    const now = Math.floor(Date.now() / 1000);
    const token = await signEnterpriseLicense(
      {
        iss: "ezzo-cloud",
        sub: "ezzo-cloud-saas",
        tier: "saas",
        maxSeats: 1000,
        features: ["*"],
        iat: now - 10,
        exp: now + 86_400,
      },
      licKeys.privateKeyB64,
    );

    const licensedApp = createControlPlaneApp({
      store,
      roomSigningKey: roomKeys.privateKey,
      rooms,
      license: { enforce: true, token, publicKeyB64: licKeys.publicKeyB64 },
      resolveActor: async () => ({ userId: "u_1", name: "Alice" }),
    });

    const okHealth = (await (await licensedApp.request("/rpc/health")).json()) as {
      license: { mode: string; tier: string };
    };
    expect(okHealth.license.mode).toBe("licensed");
    expect(okHealth.license.tier).toBe("saas");

    const okRpc = await licensedApp.request("/rpc/orgs/bootstrap", { method: "POST" });
    expect(okRpc.status).toBe(200);
  });
});
