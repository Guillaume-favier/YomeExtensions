// SPDX-FileCopyrightText: 2026 Inkdex
//
// SPDX-License-Identifier: GPL-3.0-or-later

import { ContentRating, SourceIntents, type ExtensionInfo } from "@paperback/types";

export default {
  name: "CoffeeManga",
  description: "Extension that pulls content from coffeemanga.net.",
  version: "1.0.0-alpha.3",
  icon: "icon.png",
  language: "en",
  contentRating: ContentRating.MATURE,
  capabilities: [
    SourceIntents.CHAPTER_PROVIDING,
    SourceIntents.CLOUDFLARE_BYPASS_PROVIDING,
    SourceIntents.DISCOVER_SECTION_PROVIDING,
    SourceIntents.SEARCH_RESULT_PROVIDING,
  ],
  badges: [],
  developers: [
    {
      name: "Yome",
      github: "https://github.com/Guillaume-favier",
    },
  ],
} satisfies ExtensionInfo;
