import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// The archive is prerendered on every deployment.
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
});
