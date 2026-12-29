// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import { type Cookie, type Request, type TestLogger } from "@paperback/types";
import { assert } from "chai";

import { rankByTitle } from "../LeagueOfComicGeeks/Implementations/SearchResults/main.js";
import type { LOFCGIssueEntry } from "../LeagueOfComicGeeks/Implementations/Shared/models/main.js";
import { findIssueForChapter } from "../LeagueOfComicGeeks/Implementations/Shared/parser/comic.js";
import { LeagueOfComicGeeks } from "../LeagueOfComicGeeks/main.js";
import sourceInfo from "../LeagueOfComicGeeks/pbconfig.js";
import { storeBypassCookies } from "../LeagueOfComicGeeks/Services/Requests.js";
import { TestSuite, registerDefaultTests } from "./suite.js";

const SITE = "https://leagueofcomicgeeks.com/";
const bypassRequest: Request = { url: SITE, method: "GET" };

function issue(
  issueId: string,
  number: number | null,
  extra: Partial<LOFCGIssueEntry> = {},
): LOFCGIssueEntry {
  return {
    issueId,
    title: number === null ? "Series Annual" : `Series #${number}`,
    number,
    offNumbering: false,
    cover: null,
    releaseDate: "",
    pull: false,
    collected: false,
    read: false,
    wanted: false,
    rating: 0,
    ...extra,
  };
}

export async function runTests(logger: TestLogger) {
  const suite = new TestSuite("LeagueOfComicGeeks tests", logger);
  //@ts-expect-error mixins error
  registerDefaultTests(suite, LeagueOfComicGeeks, sourceInfo);

  suite.test("stores login cookies with an expiry so they survive restarts", async () => {
    const cookies: Cookie[] = [
      { name: "cf_clearance", value: "clearance", domain: ".leagueofcomicgeeks.com", path: "/" },
      { name: "ci_session", value: "session", domain: "leagueofcomicgeeks.com", path: "/" },
    ];

    storeBypassCookies(LeagueOfComicGeeks.cookieStorageInterceptor, cookies);

    const stored = LeagueOfComicGeeks.cookieStorageInterceptor.cookiesForUrl(SITE);
    for (const name of ["cf_clearance", "ci_session"]) {
      const cookie = stored.find((c) => c.name === name);
      assert.isDefined(cookie, name);
      // Paperback only persists cookies that have an expiry date.
      assert.instanceOf(cookie?.expires, Date, name);
    }
  });

  suite.test("replaces a stale Cloudflare cookie stored under another path", async () => {
    storeBypassCookies(LeagueOfComicGeeks.cookieStorageInterceptor, [
      { name: "cf_clearance", value: "stale", domain: ".leagueofcomicgeeks.com", path: "/comic" },
      { name: "ci_session", value: "session", domain: "leagueofcomicgeeks.com", path: "/" },
    ]);
    storeBypassCookies(LeagueOfComicGeeks.cookieStorageInterceptor, [
      { name: "cf_clearance", value: "fresh", domain: ".leagueofcomicgeeks.com", path: "/" },
    ]);

    const stored = LeagueOfComicGeeks.cookieStorageInterceptor.cookiesForUrl(
      `${SITE}comic/123/title`,
    );
    assert.equal(stored.find((c) => c.name === "cf_clearance")?.value, "fresh");
    // A login cookie the bypass did not return is kept.
    assert.equal(stored.find((c) => c.name === "ci_session")?.value, "session");
  });

  suite.test("Cloudflare bypass keeps the login session instead of the bypass one", async () => {
    storeBypassCookies(LeagueOfComicGeeks.cookieStorageInterceptor, [
      { name: "ci_session", value: "logged-in", domain: "leagueofcomicgeeks.com", path: "/" },
    ]);

    await LeagueOfComicGeeks.cloudflareBypassCompleted(
      bypassRequest,
      [
        { name: "cf_clearance", value: "clearance", domain: ".leagueofcomicgeeks.com", path: "/" },
        { name: "ci_session", value: "anonymous", domain: "leagueofcomicgeeks.com", path: "/" },
      ],
      {},
    );

    const stored = LeagueOfComicGeeks.cookieStorageInterceptor.cookiesForUrl(SITE);
    assert.equal(stored.find((c) => c.name === "cf_clearance")?.value, "clearance");
    assert.equal(stored.find((c) => c.name === "ci_session")?.value, "logged-in");
  });

  suite.test("matches a source chapter to an issue by the number in its title", async () => {
    const issues = [issue("1", 1), issue("2", 2), issue("3", 3)];

    // Batcave numbers chapters by position, and splits issues into parts.
    const match = findIssueForChapter(issues, 99, "Batman (2025) #2 – Part 1");

    assert.equal(match?.issueId, "2");
  });

  suite.test("matches a source chapter to an issue by chapter number", async () => {
    const issues = [issue("1", 1), issue("2", 2)];

    const match = findIssueForChapter(issues, 2, "Song of a Blackbird – Part 2");

    assert.equal(match?.issueId, "2");
  });

  suite.test("matches a source chapter to an issue by release date", async () => {
    const issues = [
      issue("10", 10, { releaseDate: "2026-01-07" }),
      issue("11", 11, { releaseDate: "2026-01-14" }),
    ];

    const match = findIssueForChapter(
      issues,
      42,
      "Something Else – Part 1",
      new Date("2026-01-14"),
    );

    assert.equal(match?.issueId, "11");
  });

  suite.test("matches the only issue of a series", async () => {
    const issues = [issue("500", null, { title: "Song of a Blackbird (2025)" })];

    const match = findIssueForChapter(issues, 2, "Song of a Blackbird – Part 2");

    assert.equal(match?.issueId, "500");
  });

  suite.test("leaves a chapter unmatched when nothing fits", async () => {
    const issues = [issue("1", 1), issue("2", 2)];

    const match = findIssueForChapter(issues, 42, "Something Else – Part 1");

    assert.isUndefined(match);
  });

  suite.test("ranks search results that match the title (and year) first", async () => {
    const series = (name: string) => ({
      id: name,
      name,
      url: `https://leagueofcomicgeeks.com/comics/series/${name}`,
      cover: null,
      publisher: "",
      issueCount: 1,
    });
    const results = rankByTitle(
      [series("Absolute Batman"), series("Batman (2016)"), series("Batman (2025)")],
      "Batman (2025-)",
    );

    assert.equal(results[0]?.name, "Batman (2025)");
  });

  await suite.run();
}
