<!--
SPDX-FileCopyrightText: 2026 The Inkdex maintainers

SPDX-License-Identifier: CC-BY-SA-4.0
-->

# League of Comic Geeks tracker extension

Notes on the League of Comic Geeks extension (`src/LeagueOfComicGeeks`,
version `1.0.0-alpha.8` at the time of writing). It integrates
leagueofcomicgeeks.com as a Paperback tracker: search/link a title, track
issues in the site's lists, and sync reading progress.

## How a tracker extension works in Paperback

There are two different kinds of extensions:

- **Sources** (e.g. Batcave) give you the content: series, chapters, pages.
- **Trackers** (this extension, AniList, MangaUpdates) represent an account on
  a tracking site.

A tracker is used in two ways:

1. **Linking.** On a manga in the library, pick a tracker and choose the
   matching entry on the tracking site. That search uses the tracker's
   `getSearchResults`.
2. **Sync.** When a chapter is finished in the source, Paperback queues a
   _read action_ and hands it to the linked tracker's
   `processChapterReadActionQueue`. The tracker turns it into an update on the
   website.

The extension also provides its own Discover/Search/Manga-details methods so
it can be browsed, and a per-title management form (the toggles screen) for
manual edits.

League of Comic Geeks tracks every **issue** separately (pull, collection,
read, wish list, rating) and has no "chapters read" counter, so each finished
chapter has to be matched to a specific LoCG issue.

## What the extension does

Capabilities declared in `pbconfig.ts`:

- `SETTINGS_FORM_PROVIDING` — WebView login (obtains Cloudflare clearance) or
  username/password login; automatic read / automatic collection toggles;
  logout.
- `DISCOVER_SECTION_PROVIDING` — New This Week (current Wednesday's releases),
  Most Popular Series, Highly Rated Series.
- `SEARCH_RESULT_PROVIDING` — series or issue search, sorting (A-Z, Z-A,
  community rating, most pulled), advanced search form.
- `PROGRESS_PROVIDING` — `getMangaProgress`,
  `processChapterReadActionQueue`, `getMangaProgressManagementForm`.
- `CLOUDFLARE_BYPASS_PROVIDING` — raises `CloudflareError` when a challenge is
  seen on a GET, and stores the clearance cookies returned by the bypass.

## How it works internally

- **File layout** — mirrors the other trackers in this repo:
  `main.ts`, `pbconfig.ts`, `interceptors.ts`, `Services/Requests.ts`,
  `Implementations/{SettingsForm,SearchResults,DiscoverSection,Manga,MangaProgress,Shared}`.
- **Session** — after login, `lofcg_session` is stored in secure state, and the
  site's `ci_session` cookie is stored in the cookie interceptor. Before any
  write, `assertServerSession()` asks `get_comics` who is logged in
  (`my_user_id`) and fails with a clear "login has expired" message if it is
  `0`; LoCG otherwise answers writes with a bare HTTP 500 for a dead session.
- **Cookies** — `storeBypassCookies` normalises expiry (Paperback only
  persists cookies that have one) and replaces stale copies across paths.
  Cloudflare bypass completion stores only Cloudflare cookies so its anonymous
  web view cannot overwrite the logged-in `ci_session`.
- **Cloudflare** — GETs work with the stored `cf_clearance`, but LoCG's POST
  endpoints get challenged even with a valid clearance (Cloudflare's TLS/JA3
  fingerprinting). `send()` therefore falls back to `webViewSend()`, which
  runs the POST as a `fetch()` inside `Application.executeInWebView` using the
  stored cookies. After the first challenged write, later writes go straight
  to the WebView.
- **Issue matching** (`findIssueForChapter`) — tries the issue number in the
  source chapter title (`"Batman (2025) #2 – Part 1"` → #2; also handles
  Batcave's position numbering and split parts), then the chapter number, then
  the release date, then the only issue of a series.
- **Search ranking** (`rankByTitle`) — the site orders by popularity, which
  puts "Absolute Batman" ahead of "Batman (2025)". Results are re-ranked to
  prefer exact/prefix title matches, with a boost for the year in the query.
  `titleVariants` retries without a year/subtitle (`"Batman (2025-)"` →
  `"Batman"`) when the full title returns nothing.

## Verified in the app

From real device logs:

- WebView login stores 8 cookies and `completeWebLogin` resolves the user
  (`complete - user: 916197`); `cf_clearance` is stored with its expiry.
- Linking a Batcave title to the LoCG series works with the corrected search
  ranking (`seriesId=186408`, 19 issues).
- Automatic read sync matches and writes:
  `comicId=9123940 listId=5 action=1` → WebView POST 200 →
  `complete`, and `#6/#7/#8` matched `Batman #6/#7/#8`;
  `processChapterReadActionQueue complete - success=3 failed=0`. The issues
  show as read on leagueofcomicgeeks.com.

## Implemented but not tested yet

| Feature                               | How to test                                                                                                       | What to look for in the log                                                                    |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Auto-add to collection                | Settings → "Add issues to collection" → finish a chapter                                                          | `modifyList … listId=2 … complete`                                                             |
| Management form: per-issue toggles    | Library → title → tracker form → open an issue; toggle Read / Collection / Pull / Wish, set rating → Save         | `modifyList` (lists 5/2/1/3) or `rateIssue`, then `complete`                                   |
| Management form: whole-series actions | Pull List toggle; "Mark every issue read"; "Add every issue to collection"; "Add issues I don't own to wish list" | `seriesBulkAction` for pull; per-issue `modifyList` for the rest (one WebView write per issue) |
| Un-marking                            | Turn off a Read/Collection toggle and save                                                                        | `modifyList … action=0 … complete`                                                             |
| Rating                                | Set 1–5 stars on an issue and save                                                                                | `rateIssue` … `complete`                                                                       |
| Series pull list toggle               | Toggle "Pull List" in the form                                                                                    | `seriesBulkAction … listId=1 action=subscribe`                                                 |
| Single-issue linking                  | Link a one-shot source title to a LoCG **issue**                                                                  | `comic/<issueId>` branch marks that issue directly                                             |
| Search UI                             | Sorting options, Advanced search → Format: Issues/Series, next page                                               | `[lofcg:getComics] list=search`                                                                |
| Manga details                         | Open a LoCG series/issue from search or discover                                                                  | cover, synopsis, publisher/year/genre tags                                                     |
| `getMangaProgress`                    | Library refresh should show the latest read issue                                                                 | `[lofcg:getSeriesStatus] … complete`                                                           |
| Cloudflare bypass banner              | Let `cf_clearance` expire (or clear cookies), open a series page                                                  | `blocked by a Cloudflare check` → bypass → retry works                                         |
| Logout / re-login                     | Settings → Log out → log back in; try password login too                                                          | `[lofcg:logout]`, `[lofcg:completeWebLogin]` or `[lofcg:login]`                                |
| Settings persistence                  | Change auto-read/auto-collect, restart, reopen settings                                                           | values retained                                                                                |

## Likely weak spots

- **Rating** (`POST /comic/post_rating`, `comic_id` + `score`) and **series
  pull-list subscribe** (`my_list_bulk`, no `date`/`date_type` sent) have not
  been exercised yet; they are the first candidates to need fixes.
- **Whole-series actions** perform one WebView write per issue (19 issues = 19
  WebViews), so they are slow on long runs.
- **Variants/printings** — a series can have several rows for one issue
  number; `findIssueForChapter` currently picks the regular numbering first.
- **Form state** — `MangaProgressForm.formDidSubmit` does not refresh
  `original` after saving, so a second Submit re-sends the same changes
  (idempotent, but redundant).
- `addToList` / `removeFromList` in `Requests.ts` are unused leftovers.

## Possible future work

- **Managed Collection capability** (`MANAGED_COLLECTION_PROVIDING`) — expose
  LoCG lists (Collection, Read List, Pull List, Wish List) as Paperback managed
  collections, like AniList does. The list endpoints are already implemented.
- **"My Pull List this week" discover section** (`list=1` + date).
- **Batch WebView writes** — send several `my_list_move` calls in one
  `executeInWebView` script.
- **Progress rating** — return `userRating` from `getMangaProgress` too.
- **Variant/printing disambiguation** in issue matching.

## Development and testing

```sh
npm run conformance
npm test -- LeagueOfComicGeeks
npm run bundle
```

Tests cover cookie storage/replacement, Cloudflare bypass cookie separation,
issue matching, and search ranking. The WebView write path cannot run in the
test runtime (`executeInWebView` is not implemented there) and was verified on
a device; the log lines to watch for are:

- `[lofcg:session] verified user <id>`
- `[lofcg:http] <METHOD> <url> status <code>: <snippet>`
- `[lofcg:webview] POST <url> status <code>`
- `[lofcg:modifyList] … complete`
- `[MangaProgress:processChapterReadActionQueue] … issue <title>`
- `[MangaProgress:processChapterReadActionQueue] complete - success=N failed=M`

## Origin and license

Ported from [karrot0/KakarotExtension](https://github.com/karrot0/KakarotExtension),
MIT licensed. The files keep `SPDX-License-Identifier: MIT` and
`SPDX-FileCopyrightText: 2026 Karrot`.
