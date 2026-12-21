# Deploying Blipse

## The normal way (Wrangler)

```bash
npm install
npx wrangler login
# first time only: create the resources and put their ids in wrangler.jsonc
npx wrangler d1 create blipse
npx wrangler kv namespace create blipse-media
npx wrangler d1 migrations apply blipse --remote
npx wrangler secret put BLIPSE_TOKEN      # any long random string; it opens the app
npm run deploy                            # vite build + bundle + wrangler deploy
```

`wrangler.jsonc` already holds the ids of the resources on your account (D1 `blipse`, KV `blipse-media`), so on this account only `wrangler login` and `npm run deploy` are needed.

## Switching media to R2

1. Turn on R2 in the Cloudflare dashboard (it asks for a payment method; the first 10 GB a month are free).
2. `npx wrangler r2 bucket create blipse-media`
3. In `wrangler.jsonc`, add `"r2_buckets": [{ "binding": "MEDIA_R2", "bucket_name": "blipse-media" }]`. Keep `MEDIA_KV` for now.
4. Deploy. New saves go to R2 (`MEDIA_R2` wins when both are bound). Existing saves still read from KV until they are copied; a one-off copy script is a small follow-up.

## How the first deploy was done (no API token)

The first deploy was made overnight through the Cloudflare MCP connector, which can call the Cloudflare API but can't reach GitHub, and without a Wrangler API token. So:

1. `npm run bundle` builds the Worker and the web app into `deploy/bundle/` with a `manifest.json` of SHA-256 hashes, and that folder is committed.
2. A tiny helper Worker, `blipse-deployer`, pulls `deploy/bundle/` for one commit from `raw.githubusercontent.com` into a KV namespace (`blipse-deploy`, entries expire after 2 days), checking every hash. It only answers with a key.
3. The connector reads those files from KV and calls the Workers API: static-asset upload session, then `PUT /workers/scripts/blipse` with the bindings, then the cron schedule.

Once you deploy with Wrangler, `deploy/bundle/`, the `blipse-deployer` Worker and the `blipse-deploy` KV namespace can all be deleted.
