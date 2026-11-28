import type { Hono } from "hono";

/**
 * Test support: one local HTTP server that plays both services a pipeline run talks to, so the generated
 * propose job's real `curl` and `jq` steps run unmodified.
 *
 *   - the Actions runtime's OIDC endpoint (what ACTIONS_ID_TOKEN_REQUEST_URL points at), which signs a token
 *     for whatever audience the step asks for, and
 *   - the audit-fix Worker, at the same origin, so the origin is both the broker URL the pipeline was rendered
 *     with and the audience of the OIDC token.
 *
 * The server must exist before the app does, because the app is configured with the server's URL. So it starts
 * answering 503 and `attach` supplies the app once it has been built.
 */

export interface RunnerServices {
  /** Origin of the server: the Worker's public URL. */
  readonly url: string;
  /** The value for ACTIONS_ID_TOKEN_REQUEST_URL. It already has a query string, as on a real runner. */
  readonly oidcRequestUrl: string;
  /** The value for ACTIONS_ID_TOKEN_REQUEST_TOKEN. */
  readonly oidcRequestToken: string;
  /** The audience of every OIDC token a step asked for, in order. */
  readonly requestedAudiences: string[];
  attach(options: AttachOptions): void;
  stop(): Promise<void>;
}

export interface AttachOptions {
  /** The audit-fix app, which receives every request that is not for the OIDC endpoint. */
  app: Hono;
  /** Signs the OIDC token for the audience the step requested. */
  mintIdToken(audience: string): Promise<string>;
}

const oidcPath = "/_runner/id-token";
const requestToken = "runner-request-token";

export const startRunnerServices = (): RunnerServices => {
  const requestedAudiences: string[] = [];
  let attached: AttachOptions | undefined;

  const server = Bun.serve({
    port: 0,
    fetch: async request => {
      if (!attached) {
        return new Response("the app is not attached yet", { status: 503 });
      }
      const url = new URL(request.url);
      if (url.pathname !== oidcPath) {
        return attached.app.fetch(request);
      }

      const authorization = request.headers.get("authorization");
      if (authorization !== `Bearer ${requestToken}`) {
        return Response.json({ message: "Unauthorized" }, { status: 401 });
      }
      const audience = url.searchParams.get("audience") ?? "";
      requestedAudiences.push(audience);
      const value = await attached.mintIdToken(audience);
      return Response.json({ count: 1, value });
    }
  });

  const origin = server.url.origin;
  return {
    url: origin,
    oidcRequestUrl: `${origin}${oidcPath}?api-version=2.0`,
    oidcRequestToken: requestToken,
    requestedAudiences,
    attach: options => {
      attached = options;
    },
    stop: async () => {
      await server.stop(true);
    }
  };
};
