<!--
SPDX-FileCopyrightText: 2026 The Inkdex maintainers

SPDX-License-Identifier: CC-BY-SA-4.0
-->

# YomeExtensions

Paperback extensions by me, currently including [Batcave](https://batcave.biz),
[Comix](https://comix.li), [CoffeeManga](https://coffeemanga.net) and the
[League of Comic Geeks](https://leagueofcomicgeeks.com) tracker.

## Available Extensions

- [Batcave](https://batcave.biz)
- [Comix](https://comix.li)
- [CoffeeManga](https://coffeemanga.net)
- [League of Comic Geeks](https://leagueofcomicgeeks.com)

## Installation

To add this extension to Paperback, install this repository by visiting
[this webpage][repository-installation-page].

You can also build and install it locally:

```sh
npm install
npm run bundle
```

Then serve or install the bundled extension from `bundles/0.9/stable` (or the branch you deploy from).

## Support

The source extensions (Batcave, Comix, CoffeeManga) support:

- Discover sections (popular, follows, recently added, trending, latest updates, completed, genres)
- Search with advanced filters (genres, demographics, status, content types, formats, minimum chapters, content rating)
- Content rating and content type filtering, including on the discover sections
- Scanlation group filtering
- Cloudflare/WAF security check handling, including automatic security-check captcha solving
- Configurable User-Agent and security-check settings
- Page image descrambling and decryption

The League of Comic Geeks tracker supports:

- WebView login (which also obtains Cloudflare clearance) and username/password login
- Discover sections (New This Week, Most Popular Series, Highly Rated Series)
- Search for series or issues, with sorting options
- Issue matching for read progress sync (by issue number in the chapter title, chapter number, release date, or single issue)
- Automatic Read List sync when a chapter is finished, with an optional auto-add to Collection setting
- A tracker management form for Read List, Collection, Pull List, Wish List and issue ratings, including whole-series actions
- Cloudflare handling: clearance cookies are kept, and list/rating writes run through a web view

## Development

```sh
npm install
npm run conformance
npm test -- Comix
npm test -- LeagueOfComicGeeks
npm run bundle
```

## License

GPL-3.0-or-later, except the League of Comic Geeks extension, which is MIT (from
[KakarotExtension](https://github.com/karrot0/KakarotExtension)). See `LICENSES/` for license texts.

[repository-installation-page]: https://Guillaume-favier.github.io/YomeExtensions/0.9/stable
