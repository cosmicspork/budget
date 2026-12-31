import type { Household } from "./household";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./index");
      durableNamespaces: "Household";
    }
    interface Env {
      HOUSEHOLD: DurableObjectNamespace<Household>;
      BUCKET: R2Bucket;
      /** The built page. Serve from it only after the Access check. */
      ASSETS: Fetcher;
      /** <team>.<Access domain> */
      ACCESS_TEAM_DOMAIN: string;
      /** Application Audience (AUD) tag of the Access application */
      ACCESS_AUD: string;
    }
  }
}

export type Env = Cloudflare.Env;
