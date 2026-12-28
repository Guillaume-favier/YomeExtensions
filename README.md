<!--
SPDX-FileCopyrightText: 2026 The Inkdex maintainers

SPDX-License-Identifier: CC-BY-SA-4.0
-->

# YomeExtensions

Paperback extensions by me, currently including [Batcave](https://batcave.biz),
[Comix](https://comix.li) and [CoffeeManga](https://coffeemanga.net).

## Available Extensions

- [Batcave](https://batcave.biz)
- [Comix](https://comix.li)
- [CoffeeManga](https://coffeemanga.net)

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

The extension supports:

- Discover sections (popular, follows, recently added, trending, latest updates, completed, genres)
- Search with advanced filters (genres, demographics, status, content types, formats, minimum chapters, content rating)
- Content rating and content type filtering, including on the discover sections
- Scanlation group filtering
- Cloudflare/WAF security check handling, including automatic security-check captcha solving
- Configurable User-Agent and security-check settings
- Page image descrambling and decryption

## Development

```sh
npm install
npm run conformance
npm test -- Comix
npm run bundle
```

## License

GPL-3.0-or-later. See `LICENSES/` for license texts.

[repository-installation-page]: https://Guillaume-favier.github.io/YomeExtensions/0.9/stable
