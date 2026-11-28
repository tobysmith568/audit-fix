import { describe, expect, it } from "bun:test";
import { jwtVerify } from "jose";
import { FakeClock } from "../platform/fake-clock";
import { createOidcTestIssuer, githubOidcIssuer } from "./mint-oidc";

describe("createOidcTestIssuer", () => {
  const setup = async () => {
    const clock = new FakeClock();
    const issuer = await createOidcTestIssuer({ clock });
    return { clock, issuer };
  };

  const verify = async (
    issuer: Awaited<ReturnType<typeof createOidcTestIssuer>>,
    clock: FakeClock,
    token: string,
    audience = issuer.audience
  ) => {
    const now = clock.now();
    const currentDate = new Date(now);
    return jwtVerify(token, issuer.keySet, { issuer: githubOidcIssuer, audience, currentDate });
  };

  it("mints a token that the real jose verifier accepts, with the default claims", async () => {
    const { clock, issuer } = await setup();
    const token = await issuer.mint();

    const { payload } = await verify(issuer, clock, token);

    expect(payload).toMatchObject({
      iss: githubOidcIssuer,
      aud: "https://audit-fix.test",
      repository: "me/app",
      repository_owner: "me",
      event_name: "schedule",
      job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/main"
    });
  });

  it("lets claims be overridden", async () => {
    const { clock, issuer } = await setup();
    const token = await issuer.mint({ repository: "me/other", event_name: "pull_request" });

    const { payload } = await verify(issuer, clock, token);

    expect(payload["repository"]).toBe("me/other");
    expect(payload["event_name"]).toBe("pull_request");
  });

  it("removes a claim that is overridden with undefined", async () => {
    const { clock, issuer } = await setup();
    const token = await issuer.mint({ job_workflow_ref: undefined });

    const { payload } = await verify(issuer, clock, token);

    expect("job_workflow_ref" in payload).toBe(false);
  });

  it("expires after the requested lifetime, using the injected clock", async () => {
    const { clock, issuer } = await setup();
    const token = await issuer.mint({}, { expiresInSeconds: 60 });

    clock.advance(59_000);
    await verify(issuer, clock, token);
    clock.advance(2_000);
    const attempt = verify(issuer, clock, token);

    await expect(attempt).rejects.toMatchObject({ code: "ERR_JWT_EXPIRED" });
  });

  it("is rejected when verified for a different audience", async () => {
    const { clock, issuer } = await setup();
    const token = await issuer.mint();

    const attempt = verify(issuer, clock, token, "https://someone-else.example");

    await expect(attempt).rejects.toMatchObject({ code: "ERR_JWT_CLAIM_VALIDATION_FAILED" });
  });

  it("is rejected when signed with a key the verifier does not trust", async () => {
    const { clock, issuer } = await setup();
    const token = await issuer.mintWithUntrustedKey();

    const attempt = verify(issuer, clock, token);

    await expect(attempt).rejects.toMatchObject({ code: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" });
  });

  it("shares one key pair between issuers, each keeping its own clock", async () => {
    const january = Date.UTC(2026, 0, 1);
    const july = Date.UTC(2026, 6, 1);
    const earlyClock = new FakeClock(january);
    const lateClock = new FakeClock(july);
    const early = await createOidcTestIssuer({ clock: earlyClock });
    const late = await createOidcTestIssuer({ clock: lateClock });
    const earlyToken = await early.mint();
    const lateToken = await late.mint();

    // Each token verifies against the other issuer's key set, because the keys are shared.
    const earlyResult = await verify(late, earlyClock, earlyToken);
    const lateResult = await verify(early, lateClock, lateToken);

    // Each token still carries the time of the clock it was minted with.
    expect(earlyResult.payload.iat).toBe(january / 1000);
    expect(lateResult.payload.iat).toBe(july / 1000);
  });

  it("leaves out the expiry when asked to", async () => {
    const { clock, issuer } = await setup();
    const token = await issuer.mint({}, { omitExpiry: true });

    const { payload } = await verify(issuer, clock, token);

    expect(payload.exp).toBeUndefined();
  });

  it("publishes public keys only", async () => {
    const { issuer } = await setup();

    const [key] = issuer.jwks.keys;

    expect(key?.kty).toBe("RSA");
    expect(key?.["d"]).toBeUndefined();
  });
});
