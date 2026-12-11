# SEO and GEO for company websites

English | [中文](README.zh.md)

The DSH Web sidebar plugin gives the local owner a place to audit websites, track fixes, and review past runs. When adding a site, save its name, target market, and content language.

## Install

Run these commands at the root of the Harness repository.

```sh
npm ci --prefix plugins/trade/dsh-seo-geo --ignore-scripts
pnpm dsh plugin --profile web add link:./plugins/trade/dsh-seo-geo
pnpm dsh web
```

## Use

Add a public company website and start an audit. The report shows the results and evidence for each page. Choose **Fix now** on a finding to review steps and applicable code for that page. After publishing the fix, recheck the page or save a repair task for later. A task reaches verified status once the same check passes on a recheck. The **Page description** repair view reloads the page’s public HTML and uses its body text to generate an editable summary. Copy it as plain text or as an HTML tag. Past reports remain available, and audits continue after the panel closes. The plugin stores its data in `$DSH_HOME/seo-geo/seo-geo.sqlite`. The default DSH data directory is `~/.dsh`.

An audit covers the entry page and up to nine more pages on the same site. The plugin discovers URLs from the default sitemap, sitemaps declared in `robots.txt`, and sitemap indexes. It adds internal links from the home page when it needs more samples. Each run reads up to five sitemaps. Checks use the HTML returned by the server. The crawl policy comes from `robots.txt`. Check the site logs to see actual crawler access. JSON-LD checks use parsed data, and hreflang checks validate declaration format and look for duplicates.

If local DNS returns only virtual addresses commonly used by proxies, the plugin sends the website's domain name to Cloudflare DNS over HTTPS to resolve a public address. Requests use the verified address, and the plugin checks the site boundary and public address again on every redirect. Reports record the number of pages fetched and the reason for each failure. The DSH Host must be online for an audit to run. Unfinished audits resume after restart and retain saved pages.

Basic website audits can run without a model account or third-party SEO credentials. Keyword, Search Console, competitor research, and GEO sampling features require credentials for their data sources.

## Research and monitoring

Add credentials under **Data connections**. DSH saves them in its credential store. The SEO plugin saves reports, content tasks, and GEO monitoring questions in its SQLite database. API passwords and service account private keys stay in the credential store.

- **DataForSEO** uses an API login and password. The workbench requests keyword overviews, organic Google results, estimated competitor organic traffic, ranking keywords, and answers with citations from ChatGPT Search and Gemini. Keywords and rankings come from a third party, and competitor traffic figures are estimates. Queries may incur charges. The workbench reuses local results for identical keyword, search result, and competitor queries for 24 hours. [API Access](https://app.dataforseo.com/api-access) · [Official MCP server](https://github.com/dataforseo/mcp-server-typescript)
- **Search Console** uses a service account JSON file. Enable the Search Console API in the Google Cloud project and grant that account read access to the target property. After loading the authorized properties, choose a date range, country, and device under **GSC and content opportunities** to retrieve query and page data. A request returns up to 2,500 rows. Create local content tasks from the opportunities. The CTR benchmark comes from other queries in the same ranking band in the current batch and appears when the sample is large enough.
- **GEO** lets you save questions and repeat sampling manually or explicitly enable daily or weekly paid sampling. Compare repeat samples by question, platform, region, and language. Citations come from the provider's `sources` field. The reported citation rate describes the successful samples from the current run. Sampling runs while DSH is online. After it reconnects, DSH submits an overdue sample once.

To update an installed plugin, run `npm ci --prefix plugins/trade/dsh-seo-geo --ignore-scripts` from the repository root. Then restart the local DSH Web instance that uses the plugin.

## Five-step skills

Choose **Bring into conversation** under **Five-step skills**, or start a DSH conversation message with the corresponding command. To prefill a conversation from the plugin, open a workspace or use one you opened recently. The current conversation needs a connected model to run the skill.

| Command | Use |
|---|---|
| `/seo-crawl-access` | Check crawler purpose and access, indexing directives on key pages, and CDN evidence. |
| `/seo-query-intent` | Group Search Console queries and pages by search intent, primary query, and common questions. |
| `/seo-competitor-gap` | Compare Google results and AI citation samples in the same market to identify content gaps. |
| `/seo-answer-first` | Supply an article or public URL and rewrite its subheadings and opening sentence in each section. |
| `/seo-entity-schema` | Use company and product information to draft reviewable JSON-LD and verify external entity links. |

The first three skills prefill the conversation draft with selected evidence from the current site's reports. Review and edit the draft before sending it. DataForSEO queries are initiated through the research controls. For the last two skills, add the article, product, or company information to the draft. You can also provide existing reports or files directly in the conversation.

## Products and website inquiries

In **Website Management**, register the website, product SKU, and public product URL. Once the site is connected, submit a request to publish or unpublish a product. The status and timestamp reflect the latest verification of the public page. A publicly visible product counts as published even when out of stock. The status remains pending confirmation if the page cannot be reached, blocks verification, or does not match the product. In **Inquiry inbox**, match a CRM customer by email, search for an existing customer, or create one. **Reply in Mail Center** opens a separate draft for that inquiry with the recipient, subject, and original submission. Update the inquiry status in its details.

The website server sends JSON and `Authorization: Bearer <connection token>` to `POST /local-seo-geo/connect/website`. Get the site ID and token from **Product Management → Website connection**. Store the token only on the website server. If using a reverse proxy, expose this endpoint over HTTPS. Each request includes `siteId` and `action`.

| `action` | Request and behavior |
| --- | --- |
| `changes` | Returns up to 100 `products` with `offset` pagination. Apply changes idempotently by `sku` and `revision`, ignoring older revisions. The `desired` value is `visible` for publish and `hidden` for unpublish. |
| `verify` | Provide the product `id` and `revision` to verify a change after publication. HTTP 200 with a matching `<meta name="dsh-product-id" content="product SKU">` confirms publication. HTTP 404 or 410 at the original product URL confirms unpublication. |
| `inquiry` | Requires `externalId`, `contact`, `email`, and `message`. Optional fields are `company`, `country`, `product`, and `sourceUrl`. A submission ID is recorded once per site. |

The website platform implements publication, unpublication, and form forwarding. Product records and inquiries belong to the registered site.

## Website builder drafts

Open **Website Management → Site Builder** to configure the site, edit the homepage and products, arrange pages and navigation, set up the inquiry form or checkout, and preview a release. Save drafts for different sites before choosing a production domain. The private preview navigates between the homepage, catalog, custom pages, and the sales flow for the chosen site type. Form submission is disabled there. Publishing requires a production domain, DNS, HTTPS, and verification of product visibility and form delivery.

In **Homepage and products**, automatically choose a homepage visual from the title or the first catalog item, or select business product photography or an interactive V8 illustration manually. The preview supports orbiting, cutaway, exploded and paused views. It labels an interactive compatibility mode when WebGL is unavailable. The illustration adapted from [Teardown](v8/TEARDOWN-LICENSE) represents a reference engine. Supplier materials define actual product appearance and specifications.

**Pages and navigation** supports reordering homepage blocks, creating custom pages, organizing navigation, and editing page SEO. Products can be grouped by category. B2B inquiries can include a product, and the B2C cart shows item quantities and subtotals. **Generate release** pins the saved draft for review. The cart and checkout are internal previews. Live orders, payment processing, and the public site are connected when deploying.

Choose a B2B inquiry site or a B2C store in **Site settings**. B2B offers Industrial Supply and Brand Studio templates with product inquiries. B2C offers Product Market and Collection Shop templates with product pricing, categories, a cart, and checkout preview. Switching the site type preserves products, pages, inquiry instructions, and checkout details. Older drafts can generate a new version after picking a site type. Previously generated releases keep their original content. Sites support English and Simplified Chinese. English previews and new releases identify Chinese characters in company details, products, pages, forms, and SEO. Choose imagery and logos appropriate for the site language.
