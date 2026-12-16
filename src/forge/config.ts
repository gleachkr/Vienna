// Where Vienna signs in, and through what. Client ids aren't secrets; each
// is the id of an OAuth application registered on that forge with Vienna's
// own page as its callback URL. A forge without one isn't offered.
//
// - GitLab: not confidential, scope `api` (none narrower lets it commit).
// - Codeberg: not confidential. (Not yet tried against Codeberg itself.)
// - GitHub: a GitHub App, through the proxy; see worker/wrangler.toml.
//
// GitHub can't finish a sign-in from a web page alone: its token endpoint
// wants the application's secret and allows no cross-origin requests. The
// proxy (worker/, a Cloudflare Worker) holds the secret and does that one
// exchange.

export interface ViennaConfig {
  /** The Worker's address, without a trailing slash. Empty: none. */
  proxy: string;
  github: {
    clientId: string;
    /** The GitHub App's URL name, for the link to give it access. */
    app: string;
  };
  gitlab: { clientId: string };
  codeberg: { clientId: string };
}

export const config: ViennaConfig = {
  proxy: "https://vienna-proxy.carnap.workers.dev",
  github: { clientId: "Iv23liKl4BGCYFsW3rn7", app: "vienna-proofs" },
  gitlab: { clientId: "" },
  codeberg: { clientId: "" },
};

/** Override some of the configuration (the dev server does, for tests). */
export function configure(overrides: Partial<ViennaConfig>): void {
  Object.assign(config, overrides);
}
