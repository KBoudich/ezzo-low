import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import { generateGitLabCiYaml } from "../src/gitlabMirror";
import {
  createUserGitClient,
  type GitTokenResolver,
  generateGitHubActionsYaml,
} from "../src/gitProvider";
import { MemoryControlPlaneStore } from "../src/store";

describe("Multi-cloud GitHub Actions workflow generation (AWS, Cloudflare, Hybrid)", () => {
  test("AWS-only workflow wires OIDC AWS_ROLE_ARN without Cloudflare env", () => {
    const yaml = generateGitHubActionsYaml("Orders", {
      awsRegion: "eu-west-1",
      providers: ["aws"],
    });
    expect(yaml).toContain("vars.AWS_ROLE_ARN");
    expect(yaml).toContain("aws-actions/configure-aws-credentials@v4");
    expect(yaml).toContain("aws-region: eu-west-1");
    expect(yaml).not.toContain("CLOUDFLARE_API_TOKEN");
    expect(yaml).not.toContain("CLOUDFLARE_DEFAULT_ACCOUNT_ID");
  });

  test("Cloudflare-only workflow checks & passes Cloudflare credentials without AWS OIDC", () => {
    const yaml = generateGitHubActionsYaml("Links", {
      providers: ["cloudflare"],
    });
    expect(yaml).not.toContain("configure-aws-credentials");
    expect(yaml).not.toContain("AWS_ROLE_ARN");
    expect(yaml).toContain("Check Cloudflare credentials");
    expect(yaml).toContain(`CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}`);
    expect(yaml).toContain(
      `CLOUDFLARE_DEFAULT_ACCOUNT_ID: \${{ vars.CLOUDFLARE_DEFAULT_ACCOUNT_ID || secrets.CLOUDFLARE_DEFAULT_ACCOUNT_ID }}`,
    );
  });

  test("Hybrid (AWS + Cloudflare) workflow wires BOTH AWS OIDC and Cloudflare credentials", () => {
    const yaml = generateGitHubActionsYaml("WhatsApp Hybrid", {
      awsRegion: "eu-west-1",
      providers: ["aws", "cloudflare"],
    });
    expect(yaml).toContain("vars.AWS_ROLE_ARN");
    expect(yaml).toContain("aws-actions/configure-aws-credentials@v4");
    expect(yaml).toContain("Check Cloudflare credentials");
    expect(yaml).toContain(`CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}`);
    expect(yaml).toContain(
      `CLOUDFLARE_DEFAULT_ACCOUNT_ID: \${{ vars.CLOUDFLARE_DEFAULT_ACCOUNT_ID || secrets.CLOUDFLARE_DEFAULT_ACCOUNT_ID }}`,
    );
  });
});

describe("1-Click CloudFormation OIDC template, GitHub variable sync & workspace reuse", () => {
  test("serves public CloudFormation OIDC template and auto-syncs AWS + Cloudflare variables across stacks", async () => {
    const keys = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    const rooms: RoomBroadcaster = { async broadcast() {}, async evict() {} };
    const repoVars = new Map<string, string>();
    const repoSecrets = new Map<string, { encryptedValue: string; keyId: string }>();
    const repoFiles = new Map<string, string>();

    const userGitClient = createUserGitClient({
      fetchImpl: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/actions/secrets/public-key") && method === "GET") {
          return new Response(
            JSON.stringify({
              key_id: "key_123",
              key: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
            }),
            { status: 200 },
          );
        }
        const secretMatch = url.match(/\/repos\/([^/]+\/[^/]+)\/actions\/secrets\/([^/?]+)$/);
        if (secretMatch) {
          const key = `${secretMatch[1]}:${decodeURIComponent(secretMatch[2]!)}`;
          if (method === "GET") {
            if (!repoSecrets.has(key)) return new Response("Not Found", { status: 404 });
            return new Response(JSON.stringify({ name: secretMatch[2] }), { status: 200 });
          }
          if (method === "PUT") {
            const body = JSON.parse(String(init?.body ?? "{}")) as {
              encrypted_value: string;
              key_id: string;
            };
            repoSecrets.set(key, {
              encryptedValue: body.encrypted_value,
              keyId: body.key_id,
            });
            return new Response(null, { status: 201 });
          }
        }
        const varMatch = url.match(/\/repos\/([^/]+\/[^/]+)\/actions\/variables(?:\/([^/?]+))?$/);
        if (varMatch) {
          const repoFull = varMatch[1]!;
          const varName = varMatch[2] ? decodeURIComponent(varMatch[2]) : undefined;
          if (method === "GET" && varName) {
            const val = repoVars.get(`${repoFull}:${varName}`);
            if (val === undefined) return new Response("Not Found", { status: 404 });
            return new Response(JSON.stringify({ name: varName, value: val }), { status: 200 });
          }
          if (method === "POST") {
            const body = JSON.parse(String(init?.body ?? "{}")) as { name: string; value: string };
            repoVars.set(`${repoFull}:${body.name}`, body.value);
            return new Response(null, { status: 201 });
          }
          if (method === "PATCH" && varName) {
            const body = JSON.parse(String(init?.body ?? "{}")) as { value: string };
            repoVars.set(`${repoFull}:${varName}`, body.value);
            return new Response(null, { status: 204 });
          }
        }
        if (url.match(/\/repos\/[^/]+\/[^/]+$/) && method === "GET") {
          return new Response(JSON.stringify({ default_branch: "main" }), { status: 200 });
        }
        const contentsMatch = url.match(/\/repos\/([^/]+\/[^/]+)\/contents\/([^?]+)/);
        if (contentsMatch) {
          const key = `${contentsMatch[1]}:${contentsMatch[2]}`;
          if (method === "GET") {
            if (!repoFiles.has(key)) return new Response("Not Found", { status: 404 });
            return new Response(JSON.stringify({ sha: "sha_1" }), { status: 200 });
          }
          if (method === "PUT") {
            const body = JSON.parse(String(init?.body ?? "{}")) as { content: string };
            repoFiles.set(key, atob(body.content));
            return new Response(JSON.stringify({ commit: { sha: "commit_abc" } }), { status: 200 });
          }
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const gitTokens: GitTokenResolver = {
      getLinkedProviders: async () => ["github"],
      getAccessToken: async () => "gho_test_token",
      getAccountScopes: async () => ["read:user", "user:email", "repo", "workflow"],
    };

    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      gitTokens,
      userGitClient,
      resolveActor: async (req) => {
        const userId = req.headers.get("x-test-user");
        return userId ? { userId, name: userId } : null;
      },
    });

    // 1. Public CloudFormation template endpoint works without authentication
    const cfnRes = await app.request("/public/cfn/github-oidc-role.json?owner=acme&branch=main");
    expect(cfnRes.status).toBe(200);
    const cfn = (await cfnRes.json()) as {
      AWSTemplateFormatVersion: string;
      Resources: { DeployRole: { Properties: { RoleName: string } } };
    };
    expect(cfn.AWSTemplateFormatVersion).toBe("2010-09-09");
    expect(cfn.Resources.DeployRole.Properties.RoleName).toBe("ezzo-low-deploy-acme");

    const badOwner = await app.request("/public/cfn/github-oidc-role.json?owner=../bad");
    expect(badOwner.status).toBe(400);

    // 2. Bootstrap org & create two hybrid stacks
    const boot = (await (
      await app.request("/rpc/orgs/bootstrap", {
        method: "POST",
        headers: { "x-test-user": "u_alice" },
      })
    ).json()) as { orgId: string };

    const s1 = (await (
      await app.request(`/rpc/orgs/${boot.orgId}/stacks`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "u_alice" },
        body: JSON.stringify({ name: "Hybrid One", starter: "whatsapp-hybrid" }),
      })
    ).json()) as { stack: { id: string } };

    const s2 = (await (
      await app.request(`/rpc/orgs/${boot.orgId}/stacks`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "u_alice" },
        body: JSON.stringify({ name: "Hybrid Two", starter: "url-shortener-hybrid" }),
      })
    ).json()) as { stack: { id: string } };

    // 3. Save AWS Account ID + Cloudflare Account ID on Stack 1 -> sets GitHub vars & workspace preview env
    const cfAccountId = "0123456789abcdef0123456789abcdef";
    const saveRes = await app.request(`/rpc/git/github/stacks/${s1.stack.id}/cloud-access`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": "u_alice" },
      body: JSON.stringify({
        repoFullName: "acme/hybrid-one",
        awsAccountId: "123456789012",
        cloudflareAccountId: cfAccountId,
      }),
    });
    expect(saveRes.status).toBe(200);
    expect(repoVars.get("acme/hybrid-one:AWS_ROLE_ARN")).toBe(
      "arn:aws:iam::123456789012:role/ezzo-low-deploy-acme",
    );
    expect(repoVars.get("acme/hybrid-one:CLOUDFLARE_DEFAULT_ACCOUNT_ID")).toBe(cfAccountId);

    // 4. Pushing Stack 2 automatically writes Hybrid workflow + inherits BOTH workspace variables with 0 manual steps!
    const pushRes = await app.request(`/rpc/git/github/stacks/${s2.stack.id}/push`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_alice" },
      body: JSON.stringify({ repoFullName: "acme/hybrid-two", branch: "main" }),
    });
    expect(pushRes.status).toBe(200);
    const pushed = (await pushRes.json()) as { syncedVariables: string[] };
    expect(pushed.syncedVariables).toEqual(["AWS_ROLE_ARN", "CLOUDFLARE_DEFAULT_ACCOUNT_ID"]);
    expect(repoVars.get("acme/hybrid-two:AWS_ROLE_ARN")).toBe(
      "arn:aws:iam::123456789012:role/ezzo-low-deploy-acme",
    );
    expect(repoVars.get("acme/hybrid-two:CLOUDFLARE_DEFAULT_ACCOUNT_ID")).toBe(cfAccountId);
    const workflow = repoFiles.get("acme/hybrid-two:.github/workflows/ezzo-deploy.yml") ?? "";
    expect(workflow).toContain("vars.AWS_ROLE_ARN");
    expect(workflow).toContain("CLOUDFLARE_API_TOKEN");
    expect(workflow).toContain("CLOUDFLARE_DEFAULT_ACCOUNT_ID");

    // 5. GitLab public CloudFormation OIDC template + Hybrid .gitlab-ci.yml
    const glCfnRes = await app.request(
      "/public/cfn/gitlab-oidc-role.json?namespace=acme&branch=main&region=eu-west-1",
    );
    expect(glCfnRes.status).toBe(200);
    const glCfn = (await glCfnRes.json()) as {
      Resources: {
        GitLabOidcProvider: { Properties: { Url: string; ClientIdList: string[] } };
        DeployRole: {
          Properties: {
            RoleName: string;
            AssumeRolePolicyDocument: {
              Statement: Array<{ Condition: { StringLike: Record<string, string> } }>;
            };
          };
        };
      };
    };
    expect(glCfn.Resources.GitLabOidcProvider.Properties.Url).toBe("https://gitlab.com");
    expect(glCfn.Resources.GitLabOidcProvider.Properties.ClientIdList).toEqual([
      "https://sts.amazonaws.com",
    ]);
    expect(glCfn.Resources.DeployRole.Properties.RoleName).toBe("ezzo-low-gitlab-acme");
    expect(
      glCfn.Resources.DeployRole.Properties.AssumeRolePolicyDocument.Statement[0]?.Condition
        .StringLike["gitlab.com:sub"],
    ).toBe("project_path:acme/*:ref_type:branch:ref:main");

    const glCiHybrid = generateGitLabCiYaml({
      stackName: "Hybrid GL",
      awsRegion: "eu-west-1",
      providers: ["aws", "cloudflare"],
    });
    expect(glCiHybrid).toContain("AWS_OIDC_TOKEN:");
    expect(glCiHybrid).toContain("AWS_WEB_IDENTITY_TOKEN_FILE=/tmp/aws-oidc-token");
    expect(glCiHybrid).toContain('export AWS_REGION="eu-west-1"');
    expect(glCiHybrid).toContain("CLOUDFLARE_API_TOKEN");
    expect(glCiHybrid).toContain("CLOUDFLARE_DEFAULT_ACCOUNT_ID");
    expect(glCiHybrid).not.toContain("--frozen-lockfile");

    const glCiCfOnly = generateGitLabCiYaml({
      stackName: "Links GL",
      providers: ["cloudflare"],
    });
    expect(glCiCfOnly).not.toContain("AWS_OIDC_TOKEN");
    expect(glCiCfOnly).toContain("CLOUDFLARE_API_TOKEN");

    // 6. Zero-knowledge GitHub public-key + sealed secret forwarding
    const keyRes = await app.request(
      `/rpc/git/github/stacks/${s1.stack.id}/secret-key?repoFullName=acme/hybrid-one`,
      { headers: { "x-test-user": "u_alice" } },
    );
    expect(keyRes.status).toBe(200);
    const pubKey = (await keyRes.json()) as { keyId: string; key: string };
    expect(pubKey.keyId).toBe("key_123");

    const putSecretRes = await app.request(`/rpc/git/github/stacks/${s1.stack.id}/secret`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": "u_alice" },
      body: JSON.stringify({
        repoFullName: "acme/hybrid-one",
        name: "CLOUDFLARE_API_TOKEN",
        encryptedValue: "c2VhbGVkX2NpcGhlcnRleHRfb25seV8xMjM0NTY3ODkw",
        keyId: pubKey.keyId,
      }),
    });
    expect(putSecretRes.status).toBe(200);
    expect(repoSecrets.get("acme/hybrid-one:CLOUDFLARE_API_TOKEN")?.keyId).toBe("key_123");

    const accessAfter = (await (
      await app.request(
        `/rpc/git/github/stacks/${s1.stack.id}/cloud-access?repoFullName=acme/hybrid-one`,
        { headers: { "x-test-user": "u_alice" } },
      )
    ).json()) as { repoHasCloudflareToken: boolean };
    expect(accessAfter.repoHasCloudflareToken).toBe(true);
  });
});
