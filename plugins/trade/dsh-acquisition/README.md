# Customer acquisition

English | [中文](README.zh.md)

This Web sidebar plugin includes lead search, automated acquisition flows, customer management, and outreach tasks. Page templates, styles, and business logic are under `runtime/frontend`, with the API and runner under `runtime/backend` and `runtime/goodjob-runner`. The frontend mounts in the Harness main panel using Shadow DOM and calls the same-origin `/local-acquisition/` endpoint.

## Local operation

For standalone installations, launch the Web profile with the plugin installed. Opening Customer acquisition starts the local API and runner. By default, MySQL configuration and the working directory are under `~/.dsh/acquisition/service`, with data in the `acquisition` database. The plugin runs independently of the original CRM services. Live searches require a configured local Codex CLI and network access. Keep the page open while an automated flow runs.

## Customer follow-up

Open Customers to switch between collected leads, the public pool, and your customers. Collected records retain sources and contacts. Edit a record, convert it to a customer, or place it in the public pool. Link a similar profile or create another one. Customers created manually go directly to your list. A public profile shows its history and can be claimed. Returning it requires a reason. Both operations check the ownership version.

Each profile shows notes, reminders, sends and replies, stage changes, and ownership history. Ownership and sales stages are independent. Queued recipients appear as scheduled. A successful send or a manually recorded send moves the record into communication. Subsequent stages include unsuitable, negotiating, and regular, with S/A/B/C ratings for regular customers. Reply filters use delivery logs and matching email headers. The mail integration uses column-level read permissions.

Select a follow-up stage and click **Save record** to apply it. Closing the profile discards the unsaved selection. A stage change alone needs no note. If you also enter a note, the history records the stage change and note separately. Changing the next follow-up time requires a note.

Open a sent message from the follow-up history to view email activity and its status badge: Sent, Failed, Bounced, or Read. Read reflects a recorded open signal. Closing the message returns to the same customer profile.

The follow-up status column shows the latest recorded send outcome for each customer as Sent, Failed, or Read. Bounce details appear in the message history. Company Web reads delivery and click events from the company API. The following callback instructions apply to standalone installations. Geeksend sends request open tracking. To collect opens, set a random 32-character or longer URL-safe `GEEKSEND_WEBHOOK_SECRET` in the acquisition service `env`, restart Harness, and expose only the callback via HTTPS. Register the URL ending in `/local-acquisition/webhooks/geeksend/opened/<secret>` in Geeksend with object `campaign_email` and action `opened`. The receiver matches the task or send identifier and original recipient and stores the first open. The same receiver can subscribe to `replied`. It records the first reply time on a uniquely matched send. The mailbox sync continues to handle reply content and automated reply classification. Send results and bounce reports continue to arrive through the result query and inbox sync, respectively.

When another Harness instance sends through the same Geeksend integration, set `GEEKSEND_ACCEPT_REMOTE_OPENS=true` in the public receiver’s acquisition service `env`. On the sending instance, set `GEEKSEND_OPENS_DATABASE_URL` to the receiver’s acquisition database using TLS with its CA and an account granted SELECT on the `team_id`, `owner_id`, `message_id` and `opened_at` columns of `dsh_geeksend_opens`. Both instances use the same configured owner and team. The public receiver stores the first open using the Geeksend task or send identifier and the original recipient. The sending instance matches these stored times with its local sends. A Geeksend message marked Unread has no recorded open signal.

The public pool uses the same reply judgment for manual and automated messages. When inbox sync links a reply to a system SMTP or Geeksend send, a confirmed human reply moves the customer to the sender’s customer list and sets their stage to In conversation. Automatic replies stay in the public pool. Uncertain replies remain there for review in the follow-up details.

Harness uses the configured business account as the current owner.

### Device outbox

In Company Web, run `pnpm start`, sign in and open Customer management → Outreach settings. Enable the local queue to generate drafts for your collected contacts with an address and no prior send. The scheduler checks every minute while the client runs. Public, reassigned and already enrolled contacts stay out. Review, edit or rewrite drafts in the outbox, then queue the selected messages. Only addresses marked valid by Geeksend qualify. Losing the company connection, a changed recipient or an unresolved stop check blocks delivery.

The company API supplies customers, Geeksend verification, public pool reviews and acquisition history. Both the outbox and manual campaigns use the default or sole enabled company model. Sign in and bind a mailbox in Mail center. With multiple mailboxes, choose a sender in Outreach settings. Drafting works without a mailbox. Customers need no Geeksend keys or local writing tools. Use one sending device per account. Drafts and the queue stay on that device.

Automatic sending starts off. When enabled it applies to newly collected contacts. Earlier contacts and rewritten drafts require review. Sending policy controls recipient business hours, follow-ups without replies (initially two at two-day intervals) and replies to confirmed human responses. Follow-up switches independently authorize delivery and start off. The device classifies incoming requests and shares only a category such as pricing or samples with the company model. Review uncertain replies manually. Pause the queue to suspend writing and delivery.

### Geeksend email verification

For the company verification server or a standalone installation, get credentials from [Geeksend account API settings](https://app.geeksend.com/account/api). Set `GEEKSEND_CLIENT_ID` and `GEEKSEND_CLIENT_SECRET` in the `env` section of `~/.dsh/acquisition/service/config.json` or in the environment that launches Harness, then restart Harness.

The server verifies existing, new and edited addresses. Each team reuses address results for 30 days. Company Web requires valid email addresses and pauses delivery when it cannot confirm ownership, verification or stop signals. Review and resume older tasks after upgrading.

Standalone campaigns retain local Geeksend bindings and verification rules. Company Web sends via local SMTP and shows recent synchronized results in Mail center. Administrators must update the company service and allow acquisition jobs, history and public pool reviews under `/trade-admin/api/business/workbench/`.

## Build

See the [installation guide](../README.md) for setup and port selection. After installation, run `npm --prefix . run build` here to rebuild sidebar assets and `npm --prefix . test` to verify follow-up stages and delivery history.
