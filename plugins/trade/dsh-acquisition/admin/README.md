# Company administration

English | [中文](README.zh.md)

The Web profile serves an independent sign-in at `/trade-admin/`. The platform administrator creates companies, initializes their administrators, views members, sets seat limits and manages employees. A company administrator manages employees and assigns sales, manager or administrator roles within their own company. Each active account, including a company administrator, occupies one seat. Suspending an employee releases the seat and invalidates their current sessions. Activating a member and changing the limit serialize on the same company row in MySQL.

The DSH Web sidebar shares the Tiancheng Education logo with the sign-in page and the administration header. The collapsed sidebar shows the red emblem. The DSH Web sidebar shows Administration to platform and company administrators. Platform administrators can see each company’s total members and active seats and reset the password of a member. Company administrators see their own employee management page. Employees use the business pages. Passwords are shown to the operator when creating or resetting an account. Reset invalidates the previous password and sessions.

## Employee workspace

Employees sign in with accounts created by their administrator. The Web workspace includes Customers, Companies and Acquisition. Companies shows collected prospect profiles. Platform Company administration manages tenant accounts and seats. Sales representatives see their own records, sales managers see their authorized departments and company administrators see their own company. The same database stores customer records, company profiles and acquisition runs. Keyword acquisition uses AnySearch and checks public websites that allow crawling. Employees can also enter a public HTTPS company website directly. New customers belong to the employee who started the run. A domain already collected by the same company keeps its current owner.

Set `TRADE_ANYSEARCH_API_KEY` to use a specific search account. Otherwise, keyword discovery uses anonymous AnySearch requests. The Web workflow searches and verifies public sites. The local plugin continues to provide CLI research.

The account menu at the bottom left of DSH shows the same company login as Settings → Account settings. Hover over the menu button to see the full login when the sidebar is narrow or collapsed. Members can change their login and password after confirming their current password. A login can be a custom username, phone number or email address. Logins are case-insensitive, exclude whitespace and must be distinct from existing logins and the platform alias. A phone number still requires a password. A configured platform alias remains the sign-in name. Changing a login or password invalidates other sessions and issues a fresh session to the current browser. Administration opens the company directory for platform administrators and employee management for company administrators. The platform employee directory searches across companies. Initial passwords, password resets and password changes require 6–128 characters for platform administrators, company administrators and employees. Leave the new password blank in Account settings to keep the current password.

In Member management and All employees, platform administrators can change a member’s login or reset their password. Enter a password of 6–128 characters or leave the field blank to generate one. Either change invalidates the member’s existing sessions. Saving the same login leaves their sessions valid.

With desktop sync enabled, the dashboard counts confirmed deliveries synced from the signed-in member’s devices. It can also read Customer Management and Mail Center data from the same deployment. Set `tenantId`, `memberIds`, `sourceOwner`, `sourceTeam`, and `mailboxId` in the private `$DSH_HOME/trade-admin/dashboard-source.json` file and restart the service. Named members need tenant-wide customer and communication read permissions. Sending a reply also requires tenant-wide communication send permission and uses the connected Mail Center mailbox. Confirmed replies move immediately out of the pending list. If the outcome is uncertain, check the original thread in Mail Center.

Open the Trade AI Assistant from the Tiancheng logo at the bottom right of the dashboard. The default is Conversation with CodeBuddy. The assistant automatically selects the appropriate email writing skill. Read and write mode can save an answer as a personal document after the user confirms its title. Data lookups and citations use the current account’s permissions. The configured local CodeBuddy Runner must be online for model responses.

Open the Knowledge base in the standalone administration workspace. The DSH sidebar does not include it. It accepts PDF, DOCX, TXT, MD and CSV files up to 5 MB, and PDF files must contain extractable text. Documents can be private, department-wide or company-wide. Publishing a shared document requires the corresponding management permission. Search, original downloads, and assistant citations use the same visibility rules. Authorized members can restore archived documents.

## Accounts and models

On the standalone administration server, members use their assigned username, phone number or email address at `/trade-admin/login`. Platform administrators go to `/trade-admin/platform`, company administrators to `/trade-admin/company`, and sales managers and representatives to `/trade-admin/workspace`. Company and employee workspaces show data according to company and role. Local owners can open the native DSH workbench from their private launch link and return there after signing in again.

Platform administrators manage their own providers and default under Settings → Models → My models. They select a company in the same section to add shared models and set one enabled model as the default for new conversations. Inside Harness, Company management → Configure models opens that same Settings section for the selected company. The standalone Trade workspace also offers company model management. Company administrators and employees can add their own OpenAI-compatible providers under Model settings and choose a provider in a conversation. Switching models in a session applies to that session. A model configuration takes a public HTTPS provider address, model ID and API key. MySQL stores API keys as authenticated ciphertext. Keep the private `$DSH_HOME/trade-admin/model-key` file with database backups. Editing an existing configuration without entering a key retains its key. Changing an API address requires entering a key. Employees can also open the personal provider form directly from the conversation model picker.

The Trade Web profile opens plugin management directly from the sidebar. Add plugin at the upper right offers plugin creation. Native Web Settings → Models reuses the Harness inline custom provider editor and reads and writes the same MySQL configuration through the Trade backend. Each managed configuration supports one model ID at a public HTTPS OpenAI Chat Completions endpoint. The native model picker requires both the local owner's Web access and an active Trade workspace sign-in. Sign-out clears the available models and cancels pending model requests. Native conversations use the company and personal providers for text and tool calls. The separate acquisition runner keeps its own settings.

Company administrators configure separate Volcengine Agent Plan keys for Seedream images and Seedance videos under **火山技能密钥**. Platform administrators can manage each company from its row in Company management and set their own two keys in Account settings. A member uses only their company’s configuration. Platform accounts use their own configuration. The server stores AES-256-GCM ciphertext in MySQL and returns only configured status. Key changes take effect on the next provider request. The native trade conversation authorizes the installed skills to call the local relay. Only the relay sends the selected key to Volcengine. Managed video history is scoped to tasks created through this relay.

## Run locally

Use the [trade runtime setup](../../README.md) to materialize the acquisition runtime and its npm dependencies. Set `DSH_HOME` to a dedicated profile directory and `TRADE_ADMIN_DATABASE_URL` to an empty MySQL database owned by the backend. From the repository root run:

```sh
node plugins/trade/dsh-acquisition/admin/setup.mjs
pnpm dsh plugin --profile web add "$PWD/plugins/trade/dsh-acquisition/admin"
pnpm dsh web --host 127.0.0.1 --port 3080 --no-open
```

Open `http://127.0.0.1:3080/trade-admin/`. Initial platform credentials are generated in `$DSH_HOME/trade-admin/platform-login.txt`. Set `TRADE_ADMIN_EMAIL` before initialization to choose a different login email. The plugin loads its database configuration from `$DSH_HOME/trade-admin/database.json`. Keep both files private. The acquisition runtime directory must remain beside this plugin.

The administration profile can map a username to one existing platform user. Set `platformLogin` in the private `database.json` to an object containing `alias` and the platform user’s `userId`. With this mapping, that platform user signs in with the alias. Employees use their assigned logins.

For a server deployment, expose only the `/trade-admin/` path through an HTTPS reverse proxy, set `TRADE_ADMIN_HTTPS=1` and keep the DSH owner interface and MySQL on the private network. Re-run setup on an existing administration profile to create the business tables and the company and platform default tables. The cloud pilot uses the same database for accounts and business data. The local desktop client and single-user plugin retain their own identities.

For the MySQL admission regression, set `TRADE_ADMIN_TEST_URL` to a running disposable administration endpoint and `TRADE_ADMIN_TEST_LOGIN_FILE` to its platform login file. Run `node --test plugins/trade/dsh-acquisition/admin/management.test.mjs`. Each run provisions two test companies.

Set `TRADE_ADMIN_TEST_ACQUISITION_SITE` to a public HTTPS website to test independent acquisition, deduplication within a company and cross-company write rejection.

## Company desktop API

The platform account menu at the bottom of the sidebar opens account and model settings and signs out. These actions use the company API.

In the local company Web client, employees can select enabled company and personal models in the composer. New conversations use the company default. Without a default, the client selects the only enabled company model or asks the employee to choose among multiple models. Existing conversations keep their selection. If it becomes unavailable, choose another model in the composer to continue. The `trade-admin` plugin uses `contextWindow` to budget history when switching models and compacting conversations. Its default budget of 131,072 tokens is configurable per deployment.

Allow `GET /trade-admin/api/models` and `POST /trade-admin/api/model-chat` at the gateway. The latter accepts both workbench text chat and native conversation requests. The server checks model access for each call and uses the server-held key to forward the request context, tool definitions and tool results to the model provider. Tools run on the local machine, which stores conversation history. Model request bodies are limited to 1 MiB.

In the local Web client, **Configure models** on a company row opens the Harness Models editor with that company selected. The **My models** action under Account settings opens the same editor for the current account. The **Volcengine skill keys** panel manages Seedream image and Seedance video credentials separately. The HTTPS proxy allows `GET` on the status paths and `PUT` or `DELETE` on the two skill paths declared in [desktop-api-routes.mjs](desktop-api-routes.mjs).

Set `desktopSync` to `true` in the server’s private `trade-admin/database.json`. Through HTTPS expose the existing `/trade-admin/api/login`, `/trade-admin/api/account`, and `/trade-admin/api/logout` routes, plus `/trade-admin/api/desktop-sync/` and `/trade-admin/desktop-hooks/geeksend/`. The client uses the existing company session. Sync scopes metadata to the signed-in company and employee. The client sends through local SMTP and pauses delivery when it cannot verify stop signals. Retrying record synchronization never resends mail.

The company administrator obtains the tenant-specific webhook URL at `/trade-admin/sync` and subscribes to opens, clicks, unsubscribes, complaints and replies under Geeksend’s `campaign_email` object. Treat the callback URL as a credential. The server matches the original recipient and Geeksend task ID or `flag` to a send. Callbacks can arrive before the send record. Duplicate notifications retain the first receipt time. Binding a mailbox alone does not give ordinary SMTP messages a Geeksend campaign ID.

An unsubscribe or complaint blocks delivery to that address across the company. The `stopReason` field shows the current reason for the block, with complaints taking precedence. Only callbacks linked to a specific message add an unsubscribe or complaint time to its delivery record and timeline.

On the loopback company client, sign in at `/` with a platform or company account. Open Administration in the DSH sidebar to view the company and employee panels at the same browser address. Bookmarks for the standalone management pages return to `/`. A platform login can manage cloud companies and employees. The company account bound to the local installation retains access to its local conversations and business tools. Allow the management paths declared in [desktop-api-routes.mjs](desktop-api-routes.mjs) at the HTTPS proxy. Allow `GET /trade-admin/api/business/dashboard` for the company dashboard. The company server applies its existing role checks. Knowledge base requests are outside this API surface.

Allow the company inbox endpoints under `/trade-admin/api/desktop-sync/inbox/`. GET supports `bindings`, `folders`, `messages` and `messages/:id`. POST supports `import`, `messages/:id/read` and `geeksend`. The `import` endpoint accepts up to 256 KiB of bindings and incoming message headers per request. The server stores records under the signed-in company and employee.

The dedicated Geeksend endpoint requires communication read and send permissions and uses the company acquisition service’s Geeksend credentials. The server derives the company and employee from the session, resolves the provider mailbox ID and creates the `trade_geeksend_mailboxes` mapping table at startup. Exclude request bodies from proxy, monitoring and application logs. Only an explicit save relays an app password to Geeksend over HTTPS. Routine sync excludes credentials.

The Company directory, Customers, and Customer acquisition sidebar panels use the HTTPS Workbench API under `/trade-admin/api/business/workbench/`. Enable it on the gateway for GET, POST, PUT, PATCH, and DELETE. Grant access to the source data directory with the existing dashboard binding and match the operation's company role permissions. A company account must match both the binding's tenant and member list. Excel imports use JSON up to 12 MiB. Mail sending stays on the client.
