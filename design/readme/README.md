# README assets and publication

The hero uses the [official ribbon and outlined lowercase lockup](../brand/README.md), plus the bundled Inter font. The diagrams use bundled Inter and JetBrains Mono. Both themes are rasterized so GitHub needs no scripts or fonts. The Fieldnotes atlas image and synthetic graph theme pair are existing production captures referenced in place. For the task-context capture, start the production local launcher with an isolated database, unlock it, open the bundled Fieldnotes sample, and retrieve context for “Keep new notes as private drafts” at 1440 × 900 in dark mode. The PNG shows only the sample workspace. The [repository social preview](../brand/repository-social-preview-1280x640.png) remains separate.

## Regenerate the illustrations

Use Node 24 or newer, Playwright 1.x in an isolated tooling directory, and an installed Microsoft Edge. From the repository root, run `node design/readme/generate.mjs PATH_TO_TOOLING_DIRECTORY`. Set `SEMBREL_README_BROWSER=chrome` for installed Chrome. The script reads the committed marks and fonts and writes only the six README illustrations.

## Publication checks

- While the repository is private, keep the three public-data Shields badges and the Star History chart in Markdown comments. The badge URLs contain no credentials.
- After authorized publication, check the Actions, star, and fork badge endpoints for valid, meaningful values, then uncomment their row. Confirm the actions badge tracks `main`.
- Leave Star History hidden until there is useful public history. Verify both theme URLs before enabling the token-free embed. If anonymous chart requests are rate-limited, leave it hidden. See [Star History embed guidance](https://www.star-history.com/blog/how-to-use-github-star-history#how-to-embed-the-chart-in-your-readme).
- Upload the existing social preview and set the organization avatar and repository description in GitHub if needed. The optional [organization profile](../github/organization-profile-README.md) is intended for `sembrel/.github` at `profile/README.md` once its image URLs are publicly readable.
