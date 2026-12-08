# Third-party notices

The root AGPL applies to Sembrel first-party software. The following independently licensed components retain their upstream terms.

| Component | License and redistribution notes |
| --- | --- |
| Inter and JetBrains Mono | SIL OFL 1.1. Keep the copyright and license notices with font redistribution. Review reserved font names when modifying fonts. See [Inter](app/fonts/Inter-OFL.txt) and [JetBrains Mono](app/fonts/JetBrainsMono-OFL.txt). |
| Next.js, React and MCP SDK | MIT, ISC or other permissive terms as recorded for each locked package. Preserve upstream license and copyright notices, including for code bundled into browser assets. |
| Eclipse Layout Kernel (`elkjs` 0.12.2) | Declared `EPL-2.0 OR GPL-3.0-or-later`; the package's Exhibit A names GPL-3.0-or-later as a Secondary License. Sembrel uses it under GPL-3.0-or-later, which combines with AGPL-3.0-only under section 13 of both licenses. It runs only in the server's graph worker to lay out architecture scopes and is not bundled into browser assets. Keep `node_modules/elkjs/LICENSE.md` with redistributed packages and images. |
| Lucide icons | ISC with upstream icon attribution. Retain the distributed Lucide notices, including inherited notices. |
| TypeScript and Transformers.js | Apache-2.0. Preserve applicable notices and license terms, and identify modifications as required. |
| ONNX Runtime | MIT. Preserve the runtime license and bundled third-party notices when redistributing platform binaries. |
| Saxes | ISC. Used to validate SVG structure before project icon rasterization. Retain the upstream copyright and license notice. |
| Sharp, libvips and native dependencies | Platform-specific packages include Apache-2.0, MIT and LGPL-3.0-or-later components. Review the precise binary payload and satisfy the LGPL source and replacement or relinking requirements when applicable. |
| caniuse-lite | CC BY 4.0 data. Preserve attribution, the license reference and any applicable change notices when redistributing the data. |
| Embedding models | Downloads are optional and separate from this source distribution. The BAAI BGE base model declares MIT. See [model sources and terms](SEMANTIC.md). Check the exact converted artifact's provenance and upstream license terms before bundling weights. |
| Fieldnotes, synthetic fixtures, screenshots and brand assets | Repository-authored examples and generated captures. First-party examples follow the project license. Font software and displayed third-party icons retain their respective terms. |

## Coding agent marks

These assets identify external clients in the connection UI. The product names and marks belong to their respective owners. The marks are separate from Sembrel's AGPL-licensed software.

| Mark | Source and terms |
| --- | --- |
| OpenAI Codex | The monochrome Codex glyphs are from [SVGL at revision 275f60c](https://github.com/pheralb/svgl/tree/275f60cdca53ebad501aa5cc2af5bc5d0819f99b/static/library). See the [SVGL MIT notice](public/agent-icons/SVGL-LICENSE.txt) and [OpenAI mark usage terms](https://openai.com/brand/#usage-terms). |
| OpenCode | Light and dark logo SVGs from the [OpenCode brand kit](https://opencode.ai/brand#logo). OpenCode and its logo are Anomaly trademarks. |
| Cursor | Light and dark 2D cube SVGs from the [Cursor brand kit](https://cursor.com/brand). The marks belong to Anysphere. |
| GitHub Copilot | The 24px [Copilot Octicon](https://github.com/primer/octicons/blob/3373ca66d742139a82ba6cac8e25bde287b79c15/icons/copilot-24.svg) uses the [Octicons MIT license](public/agent-icons/OCTICONS-LICENSE.txt). GitHub retains its trademark rights. The row identifies Copilot as the agent and VS Code as the editor whose executable is detected. |

Claude Code uses the unmodified [Claude sunburst from Simple Icons v16.38.1](https://cdn.jsdelivr.net/npm/simple-icons@16.38.1/icons/claude.svg) solely to identify client compatibility. The UI renders it in the current theme text color. Simple Icons lists Claude.ai as the source and specifies no asset-level license. The [Simple Icons disclaimer](https://github.com/simple-icons/simple-icons/blob/develop/DISCLAIMER.md) and [Anthropic trademark guidelines](https://www.anthropic.com/legal/trademark-guidelines) apply. Artwork redistribution and trademark permission remain unresolved. The mark is separate from Sembrel’s AGPL license and its use implies no sponsorship, affiliation, or endorsement. See [Microsoft's VS Code icon guidelines](https://code.visualstudio.com/brand) for the separate editor mark.

The lockfile records the resolved package versions and declared license expressions. For a binary package, browser bundle, or container image, inventory the actual shipped files and preserve package license texts, copyright and NOTICE files, and any source offers required by their terms. Include transitive and platform dependencies, and review the Node and operating-system packages for containers. Package metadata alone does not establish compliance for a specific binary distribution.

Keep the [Cognition research packet notices](docs/cognition-research-notices.md) with any redistribution of the frozen Checkpoint 4 review packets. Their source excerpts retain the upstream terms.
