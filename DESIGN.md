# Blipse: design

Blipse is a private taste library: images, videos and posts you save to reuse later, not a read-later queue. It is in the spirit of [Pond](https://github.com/raphaelsalaja/pond), Resurf and mymind, but it runs entirely on Cloudflare's free tier, with no machine to host, and it is built to be used by agents as much as by you.

This document pieces together the idea as discussed on 2026-12-21, and says what the prototype does today and what comes next.

## The idea in one picture

```
 Browser extension (signed-in tabs: X, Instagram, TikTok…)      Web app (drop, paste, link)
                 │  image bytes / screenshot + page URL + post text      │
                 └──────────────────────────┬────────────────────────────┘
                                            ▼
                          Cloudflare Worker (Hono 5 + Effect 4)
          ┌──────────────┬──────────────┬───────────────┬──────────────────┐
          ▼              ▼              ▼               ▼                  ▼
     media store      D1 (items,    Workers AI       FTS5 / BM25        MCP server
     KV now, R2 next  tags, boards, (Clef, Clairic,  search with the    (tools + events
                      events)        Gemma 4)        feel vocabulary)   extension, poll)
                                            ▲
                     cron every 6 h: curator │ (themes → board suggestions,
                                             │  duplicate tags → merges, retries)
```

## 1. Saving: from where you are signed in

X, Instagram and TikTok block servers (Firecrawl refuses them too), so Blipse never scrapes them from the server. It saves from where you are already signed in:

- **Chrome extension (MV3)**, in `extension/`. Right-click an image → *Save image to Blipse*; right-click a video → *Save video to Blipse*; or the toolbar button saves the tab. The extension fetches the image with your own session, reads the page's title, `og:image` and post text from the DOM, shrinks big images to ≤2048 px WebP, and posts it to the Worker with your token. Streamed videos (`blob:` URLs) can't be downloaded, so it keeps a still from a screenshot.
- **Web app**: drop a file, paste an image anywhere on the page (⌘V), or give a link. For an ordinary link the Worker fetches it: a direct image, or a page's `og:image` read with `HTMLRewriter`.
- **Later: iOS share extension** posting to the same `POST /api/items`. Not built.

Images are downscaled in the client before upload (≤2048 px). That keeps storage small and keeps every image under the 4 MB limit of the vision models. The client also makes a ~480 px WebP thumbnail (usually 15–40 KB) that the grid shows, so scrolling loads a fraction of the bytes; the full image loads only in the detail view. Saves made from a link on the server have no thumbnail yet and fall back to the full image.

## 2. Storage

| What | Where | Why |
| --- | --- | --- |
| Image and video bytes | **Workers KV** now (`MEDIA_KV`), **R2** next (`MEDIA_R2`) | R2 is the right home (10 GB free, no egress fees). It could not be turned on from the API without billing access, so media lives in KV (1 GB free, 25 MB per value) until it is. `src/worker/media.ts` has both; binding `MEDIA_R2` switches over. |
| Items, tags, boards, suggestions, events, AI usage | **D1** (SQLite) | Relational, and SQLite gives us FTS5. |
| Search index | **D1 FTS5** virtual table `items_fts` | BM25 ranking, no vector store. |

Schema: `migrations/0001_init.sql`.

## 3. Tagging: three parts and one contract

Every save gets three AI passes, run in parallel with Effect, each with a timeout, one retry, and its own failure (a broken step leaves its fields empty instead of failing the save):

1. **Fixed fields: Clef** (`@cf/cloudflare/clef-2`), Cloudflare's System One decision model. It reads the image and answers typed questions with probabilities: `kind` (one of 11), `section` (which Clumo section it feeds), and one yes/no per feel word in the vocabulary. Feel words above 0.6 become tags, best six kept. Because Clef picks from a list, these stay consistent and safe to filter on.
2. **What is printed in it: Clairic** (`@cf/cloudflare/clairic`), Cloudflare's extraction model. It pulls brand, product, price, currency, handle and the visible text from the image. It only extracts what is there; it never writes.
3. **Free description: Gemma 4** (`@cf/google/gemma-4-26b-a4b-it`, vision, thinking off, JSON-schema output). One or two concrete sentences, a few feel words, and the main colors. Only a generative model can describe what something looks like, which is why this step exists.

**The vocabulary contract** (`vocab/vocab.json`) is the "verbal contract" between the tagger and anything that searches. It lists kinds, sections, sources, and the feel words, each with a meaning and synonyms (e.g. *chunky serif* → `bold-type`, *kawaii* → `cute`, *moody* → `dark`). The same file is:

- turned into Clef's questions,
- put into Gemma's prompt (prefer these words; add a new one only when none fits; new words are kept as `free` tags),
- used at search time to fold synonyms into feel words (searching "moody chunky serif" also finds `dark` and `bold-type`),
- served to agents as the MCP tool descriptions, the `get_vocabulary` tool and the `blipse://vocabulary` resource.

Change the file and every part speaks the new language.

## 4. Search: BM25 first, vectors later

Search is SQLite FTS5 over title, AI description, colors, tags, text read from the image, your note and the URL, ranked with BM25 (tags and title weigh most). There is no vector store: for one person's library this is fast, free, and explainable, the same call you made for the vault product.

**Find similar, later.** When it's wanted: store one embedding per save as a BLOB in D1 (Workers AI has a multimodal `@cf/google/embeddinggemma-2`), and brute-force cosine over a few thousand rows inside the Worker. No Vectorize index needed until the library is large.

## 5. Agents: MCP server with events

`POST /mcp` is a stateless MCP server (Streamable HTTP, JSON responses), authenticated with the same bearer token.

Tools: `search_items`, `get_item` (optionally with the image), `get_vocabulary`, `list_boards`, `create_board`, `add_to_board`, `add_tags`, `save_url`, `list_suggestions`, `resolve_suggestion`. It answers `initialize` (2025-03-26 to 2025-11-25) and `server/discover` (2026-07-28).

**Events extension** (`io.modelcontextprotocol/events`, SEP-3415): Blipse advertises it and implements `events/list` and `events/poll`. Poll mode fits a serverless Worker: the cursor is a position in the D1 `events` table, so the server keeps no per-client state, and a client that was offline resumes from its cursor. Event types: `item.saved`, `item.tagged`, `suggestion.created`, `suggestion.resolved`, `item.deleted`. Push (`events/stream`) and webhooks (`events/subscribe`) are not built; webhooks would be the next one, signed with Standard Webhooks.

## 6. The curator (background agent)

A cron trigger runs every 6 hours (`17 */6 * * *`). Today it is deterministic, no LLM:

- finishes tagging that was skipped (daily budget reached, or a model was down), five items per run;
- **spots themes**: pairs of tags that keep showing up together in the last 30 days (≥3 saves) become a *New board* suggestion;
- **merges duplicates**: free tags the vocabulary already covers ("kawaii" → `cute`), and spelling variants of each other.

Suggestions show in the web app's *Curator* tab and go out as `suggestion.created` events, so your own agent (Grok Bot team, Claude, anything MCP) can poll them and act through the tools. Accepting a board creates it; accepting a merge renames the tags and reindexes.

**Next step, as discussed:** an embedded agent that explores the library itself through the MCP tools (search, look at images, group, name themes), maintains an agentic dashboard, and pushes what it finds through the events extension. The deterministic curator is the scaffold it plugs into: same suggestions table, same events, same accept flow.

## 7. Stack

| Layer | Choice | Notes |
| --- | --- | --- |
| Server | **Hono 5.0.4** on Workers | Routes in `src/worker/index.ts` |
| Effects | **Effect 4.2.1** | The tagging pipeline: parallel model calls, timeouts, retry with exponential backoff, typed errors (`AiError`, `BudgetExceeded`), each step's `Result` handled on its own |
| Web | **React 19.3 + Vite 8 + Base UI 1.10 + TanStack Query 5** | Base UI only for the dialog, drawer and segmented control (focus, keyboard, scroll lock); everything else is plain HTML and ~10 KB of CSS in `src/web/ui.tsx` and `styles.css`. Replaced Astryx on Dec 22: JavaScript went from 295 KB to 111 KB compressed, CSS from 57 KB to 3 KB, and no web fonts to download. |
| Data | D1 + FTS5, KV (media), Workers AI, Cron Triggers, static assets | All on the free plan |
| Extension | Chrome MV3, no build step | `extension/` |

## 8. Free-tier math

Limits are Cloudflare's Workers Free plan as documented on 2026-12-21. On the free plan, going over a limit makes calls fail until 00:00 UTC; it does not bill.

**Workers AI (10,000 neurons/day free; 1,000 neurons = $0.011).** Model prices from the catalog: Clef-2 $0.24/M input tokens, Clairic $0.10/M input, Gemma 4 26B $0.10/M input + $0.30/M output. Measured on the deployed Worker on 2026-12-21 (three test images, ~1,000 image tokens each), one save costs about **110 neurons**: Clef-2 ~83 (it asks 26 questions about the image), Clairic ~16, Gemma ~9. Blipse caps itself at **6,000 neurons/day** (`AI_DAILY_NEURON_BUDGET`), checked before every call and recorded in the `usage` table, which leaves 4,000 of the free 10,000 for anything else on the account. At that cap it tags about **55 saves a day**; saves beyond that wait as *pending* and the curator tags them on a later day. To tag more for the same budget, set `MODEL_DECIDE` to `@cf/cloudflare/clef-flash` (about 6× cheaper; in a side-by-side test its feel scores were noticeably less sure), which brings a save to roughly 35 neurons, about 170 saves a day.

**Everything else, per save:**

| Resource | Free limit | One save uses | Saves/day before the limit |
| --- | --- | --- | --- |
| Worker requests | 100,000/day | ~5 (upload, a few status polls) + 1 per image view not in browser cache | ~10,000+ |
| Worker CPU | 10 ms per invocation | measured ~20 ms per tagged save (the cron run that tagged 3 saves used 61 ms); Cloudflare let it finish | see the note below |
| KV writes | 1,000/day | 2: image + thumbnail (3 for a video with poster) | ~500 |
| KV reads | 100,000/day | 1 per image view not cached (images are served `immutable` for a year) | n/a |
| KV storage | 1 GB | ~0.2–0.6 MB per downscaled image | ~2,000–4,000 images in total |
| D1 rows written | 100,000/day | ~20 (item, FTS, tags, events, usage) | ~5,000 |
| D1 rows read | 5,000,000/day | a search reads a few hundred | n/a |
| D1 storage | 5 GB | ~2 KB per item | n/a |
| Cron triggers | 5 per account | 1 | n/a |

**CPU note.** Tagging is mostly waiting on the models, but the measured CPU per tagged save (~20 ms) is above the documented 10 ms free limit, and Cloudflare still ran it to completion. If it ever starts cutting runs off, the save itself is kept and stays *pending*; the cron retries it. The fixes, in order: run the three model calls as three separate invocations (a Queue or a self service binding), or move to Workers Paid.

The first ceiling you would hit is the AI cap (by design), then KV storage after a few thousand images, which is the reason to move media to R2 (10 GB free).

## 9. Security

- One owner, one token (`BLIPSE_TOKEN`, a Worker secret). The web app trades it for an `HttpOnly; Secure; SameSite=Lax` cookie; the extension and MCP send it as a bearer header. Everything except `/api/health` and `/api/login` needs it, media included.
- Media is served with `nosniff` and a locked-down CSP. Titles, notes and text read from images are untrusted data; the MCP instructions say so.
- Next: OAuth for the MCP server (so Claude and other hosted clients can connect without a pasted token), and Cloudflare Access in front of the web app.

## 10. What's next

1. Turn on R2 and switch `MEDIA_KV` → `MEDIA_R2` (and copy existing media).
2. The exploring curator agent and dashboard (section 6).
3. Webhook delivery for MCP events.
4. "Find similar" with embeddings in D1 (section 4).
5. iOS share extension.
6. Video understanding beyond the poster frame.

## Web app data layer (TanStack DB + TanStack Query)

- **TanStack DB holds the whole library in the browser** (`itemsCollection` in `src/web/queries.ts`). The first visit loads every save, 100 per request (about 1 KB of JSON each, so 1,000 saves is 10 requests and roughly 200 KB compressed). The copy is kept in IndexedDB through the Query cache (`idb-keyval` + the async persister). After that, each refresh calls `/api/items/changes?since=…` and gets only the saves changed since the newest change it has, plus the ids deleted since then. The library view's filters (kind, feel, board) are live queries that run locally with no request. This is the Linear-style part: reads are local, so they are instant.
- **Change tracking**: every write that changes what a save shows bumps its `updated_at` (`touchItems` for tags and boards); deletes are read from the `item.deleted` events.
- **Edits go through the collection**: note, boards, retag and delete change the screen at once; the collection's `onUpdate`/`onDelete` handlers call the API and then confirm the change into the synced copy. If the server refuses, TanStack DB rolls the edit back and the drawer shows why.
- **Text search stays on the server** (FTS5 + BM25). Results are shown through their local copies, so an edit or delete shows there too.
- **New saves and tagging**: after a save, and every 4 s while something is still being tagged, the newest 60 saves are pulled into the collection.
- **Grid**: TanStack Virtual with `lanes` (masonry). Each card goes into the shortest column in order, its height known up front from the saved width and height, so cards never jump; only cards near the screen are in the page.
- **Cost**: TanStack DB adds about 80 KB compressed JavaScript (its incremental query engine). The app is about 200 KB compressed in total.
- **Later**: show the first page while the rest of a first-visit load is still arriving.
