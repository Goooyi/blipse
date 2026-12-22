# Blipse

A private, Pond-like mood board that runs entirely on Cloudflare's free tier. Save images, videos and posts from anywhere (including X, Instagram and TikTok, from tabs where you're signed in); Cloudflare's AI tags each save by kind, section and *feel*; search by feel ("moody packaging", "chunky serif", "toy-like pastel"); and let your agents use the library through MCP, with events.

**Live:** https://blipse.gaaoyi.workers.dev (opens with your Blipse token)

The whole idea, the architecture and the free-tier math are in **[DESIGN.md](DESIGN.md)**. Deploying is in **[DEPLOY.md](DEPLOY.md)**.

## Try it

1. Open https://blipse.gaaoyi.workers.dev and paste your token.
2. **Save something:** press *Save* and drop an image, or paste an image anywhere on the page (⌘V), or give a link (a direct image, or a page with a preview image).
3. Watch the card say *tagging…* for a few seconds. Open it: you get a description, `kind`, `section`, feel words with confidence, colors, and any brand, price, handle or text printed in the image.
4. **Search:** type words or feel ("moody", "kawaii", "chunky serif"); feel synonyms are folded in. Or click the kind and feel chips.
5. **Boards:** open a save and add it to a board, or accept one the curator suggests in the *Curator* tab, which also shows today's AI use against the daily cap.

### The browser extension (Chrome)

1. `chrome://extensions` → turn on *Developer mode* → *Load unpacked* → pick the `extension/` folder of this repo.
2. Open the extension's *Options*, set the address to `https://blipse.gaaoyi.workers.dev` and paste the token, then *Save and test*.
3. Right-click any image → **Save image to Blipse**, any video → **Save video to Blipse**, or use the toolbar button to save the tab (its preview image, or what's on screen). The badge shows ✓ or !.

### MCP (agents)

Endpoint `https://blipse.gaaoyi.workers.dev/mcp`, Streamable HTTP, header `Authorization: Bearer <token>`. For Claude Code:

```bash
claude mcp add --transport http blipse https://blipse.gaaoyi.workers.dev/mcp --header "Authorization: Bearer $BLIPSE_TOKEN"
```

Tools: `search_items`, `get_item`, `get_vocabulary`, `list_boards`, `create_board`, `add_to_board`, `add_tags`, `save_url`, `list_suggestions`, `resolve_suggestion`. Events (`io.modelcontextprotocol/events`, poll mode): `item.saved`, `item.tagged`, `suggestion.created`, `suggestion.resolved`, `item.deleted`.

## Develop

```bash
npm install
npx wrangler d1 migrations apply blipse --local
echo 'BLIPSE_TOKEN=devtoken' > .dev.vars
npm run build && npx wrangler dev      # API + web app on :8787 (AI calls need --remote)
npm run dev                            # Vite on :5173, proxying /api, /media, /mcp to :8787
npm run typecheck
```

## Layout

```
vocab/vocab.json        the vocabulary contract (kinds, sections, feel words + synonyms)
migrations/             D1 schema (items, tags, boards, suggestions, events, usage, FTS5)
src/worker/index.ts     Hono routes, auth, cron entry
src/worker/ai.ts        Effect tagging pipeline: Clef, Clairic, Gemma 4, budget guard
src/worker/db.ts        queries, FTS5/BM25 search, reindex
src/worker/ingest.ts    saving from uploads and links
src/worker/curator.ts   themes → board suggestions, duplicate-tag merges
src/worker/mcp.ts       MCP server + events extension (poll)
src/worker/media.ts     media store: KV now, R2 when enabled
src/web/                React 19 web app (Base UI + plain CSS, TanStack Query)
extension/              Chrome MV3 extension
deploy/bundle/          built output used by the first, token-less deploy (see DEPLOY.md)
```
