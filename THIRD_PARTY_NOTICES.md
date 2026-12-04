# Third-party notices

The root AGPL applies to Sembrel first-party software. The following independently licensed components retain their upstream terms.

| Component | License and redistribution notes |
| --- | --- |
| Inter and JetBrains Mono | SIL OFL 1.1. Keep the copyright and license notices with font redistribution. Review reserved font names when modifying fonts. See [Inter](app/fonts/Inter-OFL.txt) and [JetBrains Mono](app/fonts/JetBrainsMono-OFL.txt). |
| Next.js, React, MCP SDK, React Flow and supporting D3 packages | MIT, ISC or other permissive terms as recorded for each locked package. Preserve upstream license and copyright notices, including for code bundled into browser assets. |
| Lucide icons | ISC with upstream icon attribution. Retain the distributed Lucide notices, including inherited notices. |
| TypeScript and Transformers.js | Apache-2.0. Preserve applicable notices and license terms, and identify modifications as required. |
| ONNX Runtime | MIT. Preserve the runtime license and bundled third-party notices when redistributing platform binaries. |
| Sharp, libvips and native dependencies | Platform-specific packages include Apache-2.0, MIT and LGPL-3.0-or-later components. Review the precise binary payload and satisfy the LGPL source and replacement or relinking requirements when applicable. |
| caniuse-lite | CC BY 4.0 data. Preserve attribution, the license reference and any applicable change notices when redistributing the data. |
| Embedding models | Downloads are optional and separate from this source distribution. The BAAI BGE base model declares MIT. See [model sources and terms](SEMANTIC.md). Check the exact converted artifact's provenance and upstream license terms before bundling weights. |
| Fieldnotes, synthetic fixtures, screenshots and brand assets | Repository-authored examples and generated captures. First-party examples follow the project license. Font software and displayed third-party icons retain their respective terms. |

The lockfile records the resolved package versions and declared license expressions. For a binary package, browser bundle, or container image, inventory the actual shipped files and preserve package license texts, copyright and NOTICE files, and any source offers required by their terms. Include transitive and platform dependencies, and review the Node and operating-system packages for containers. Package metadata alone does not establish compliance for a specific binary distribution.
