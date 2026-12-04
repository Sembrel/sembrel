# Sembrel brand

The mark is a single ribbon folded into an S: three identically sheared faces joined by two folds. Each fold
passes behind the face above it and creases diagonally into the face below, and the whole mark is
point-symmetric. The three faces double as the product's three layers — observed, intended, verified — which is
how the public site explains it.

## Official asset kit

The recommended [GitHub organization avatar](avatars/github-avatar-512.png) is the 512 × 512 graphite square.
Its white and neutral gray symbol has generous padding and no embedded wordmark or corner mask.

| Asset | Files |
|---|---|
| Two-tone logo | [Primary SVG](marks/sembrel-logo.svg), [on light SVG](marks/sembrel-logo-on-light.svg), [transparent 1024 px PNG](marks/sembrel-logo-transparent-1024.png) |
| Single-color logo | [Black SVG](marks/sembrel-logo-mono.svg), [white SVG](marks/sembrel-logo-mono-white.svg) |
| Mint logo | [Mint SVG](marks/sembrel-logo-mint.svg) |
| Outlined wordmarks | [Light SVG](marks/sembrel-wordmark-light.svg), [dark SVG](marks/sembrel-wordmark-dark.svg) |
| Symbol and wordmark | [Lockup on graphite SVG](marks/sembrel-lockup-on-dark.svg), [lockup on light SVG](marks/sembrel-lockup-on-light.svg) |
| Organization avatars | [512 px graphite](avatars/github-avatar-512.png), [1024 px graphite](avatars/github-avatar-1024.png), [512 px light](avatars/github-avatar-light-512.png), [512 px mint](avatars/github-avatar-mint-512.png) |
| Repository social preview | [1280 × 640 PNG](repository-social-preview-1280x640.png) |
| Favicons | [Adaptive SVG](icons/favicon.svg), [ICO](icons/favicon.ico), PNG at [16 px](icons/favicon-16.png), [32 px](icons/favicon-32.png), and [48 px](icons/favicon-48.png) |
| Application icons | [SVG](icons/app-icon.svg), PNG at [128 px](icons/app-icon-128.png), [192 px](icons/app-icon-192.png), [256 px](icons/app-icon-256.png), and [512 px](icons/app-icon-512.png), [180 px Apple touch PNG](icons/apple-touch-icon-180.png) |
| Windows app icon | [Multi-size ICO](icons/sembrel.ico) with 16, 24, 32, 48, 64, 128, and 256 px frames |
| Contact sheet | [1600 px wide PNG](contact-sheet.png), including the graphite avatar shown at actual 32, 48, 64, and 128 px sizes |

## Use and color

- The neutral mark is the default. Place the light mark and wordmark on graphite. On a light surface, use their dark
  counterparts. The 1024 px transparent PNG carries the light mark, so place it on a dark background.
- Keep one face thickness of clear space around the mark and lockup. Minimum display size is 14 px high.
  Use the standalone symbol for avatars, favicons, and other compact slots.
- Keep the folded geometry and Inter Display outlines intact. Wordmark weight is 590, tracking is −3%, and optical
  size is 32. Use the supplied paths for the lowercase `sembrel` wordmark.
- The avatar uses graphite `#141415` with light ink `#F1F1F2` and a 50% fold tone. The light avatar uses
  `#F5F5F6` with dark ink `#111113`. The optional mint `#5ED3A8` is for external brand uses on graphite.
  In the application, mint continues to indicate focus, selection, relationships, or approved intent.
- Use the knockout-fold variants for single-ink printing or embossing. Keep backgrounds flat and retain the
  full square on organization avatars so the platform can apply its own mask.
- Use “Software understood.” as the headline and “The knowledge layer for agentic software development.” as the tagline.

## Existing application assets (`public/brand`)

| File | Use |
|---|---|
| `sembrel-symbol.svg` | Mark in `currentColor`, for embedding |
| `sembrel-symbol-on-dark.svg`, `sembrel-symbol-on-light.svg` | Mark for dark or light backgrounds |
| `sembrel-symbol-mono-black.svg`, `sembrel-symbol-mono-white.svg` | One colour, folds separated by knocked-out space (print, embossing, single-ink) |
| `sembrel-lockup*.svg` | Mark plus wordmark, same five variants |
| `sembrel-app-icon.svg`, `sembrel-app-icon-192.png`, `sembrel-app-icon-512.png` | Application icon (graphite tile) |
| `sembrel-social.png` | 1200 × 630 social preview; also served as `app/opengraph-image.png` and `app/twitter-image.png` |

`app/icon.svg` is the favicon and switches ink with the browser's colour scheme; `app/apple-icon.png` is the
full-bleed touch icon.

## Regenerating

Both sets use the geometry and outlined Inter in `generate.mjs`. Run it from a scratch directory with the export
tools installed there. The `--kit-only` switch writes standalone assets to this directory. Run without it to
regenerate the app's existing exports and `app/brand.ts`.

```sh
mkdir /tmp/sembrel-brand && cd /tmp/sembrel-brand && npm init -y && npm i fontkit@2 wawoff2@2 playwright@1
node /path/to/sembrel/design/brand/generate.mjs /path/to/sembrel --kit-only
```

It uses the application's self-hosted Inter (SIL OFL 1.1) and renders the PNGs with the locally installed Chrome.
