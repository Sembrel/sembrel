# Licensing and corresponding source

Sembrel's first-party software, including its web app, CLI, worker, MCP server and bundled first-party examples, is licensed under [GNU Affero General Public License version 3 only](LICENSE). The repository-level SPDX identifier is `AGPL-3.0-only`. Independent third-party components retain their own licenses and notices.

You may use Sembrel commercially, including for development of proprietary software. Indexing a repository or storing evidence, user-authored knowledge or a database in Sembrel does not by itself license that material under AGPL. Independent applications, integrations and coding agents do not become AGPL-covered merely by communicating with Sembrel through MCP. Rights and obligations attached to those materials continue to apply.

- **Private use and modification.** Running Sembrel and making modifications for private use generally do not require publishing those changes. Section 13 applies when users interact remotely with a covered modified version over a network.
- **Distribution.** When conveying covered modified works, follow the AGPL terms, including preserving notices, identifying modifications and dates, and licensing the covered work under AGPL. When conveying object code, provide its Corresponding Source through an applicable section 6 method.
- **Modified network deployments.** Under section 13, prominently offer every remote user the Corresponding Source of the running modified version, accessible from a network server at no charge through a standard means of copying.

## Configure the source offer

The public site and About page show the upstream project by default. Before deploying a modified version, configure the running web process with these public values:

| Setting | Value |
| --- | --- |
| `SEMBREL_SOURCE_URL` | An HTTP(S) link to the Corresponding Source for the actual deployed release. Prefer an immutable revision or release archive. |
| `SEMBREL_SOURCE_VERSION` | The deployed release identifier, such as the commit SHA used to build the image. |

For Compose, put both settings in `.env.production` and recreate the web service. For a native deployment, set them in the web process environment and restart it. Verify the offer while signed out on the site and at `/about`. For deployments serving only through an API or MCP, also make the offer prominent wherever those users discover or connect to the service.

Publish the preferred form for modification with the deployed changes, required build and installation scripts, and applicable license and notices. Keep private repositories, indexed data, credentials and operational databases out of the source bundle. Update the offer with each deployment. A link helps users find source. Its accuracy, completeness, availability, and the remaining AGPL obligations are the operator's responsibility. See [third-party notices](THIRD_PARTY_NOTICES.md) when redistributing packages, images, or model files.
