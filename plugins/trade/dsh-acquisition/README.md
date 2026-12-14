# Customer acquisition

English | [中文](README.zh.md)

This Web sidebar plugin includes lead search, automated acquisition flows, customer management, and outreach tasks. Page templates, styles, and business logic are under `runtime/frontend`, with the API and runner under `runtime/backend` and `runtime/goodjob-runner`. The frontend mounts in the Harness main panel using Shadow DOM and calls the same-origin `/local-acquisition/` endpoint.

## Local operation

For standalone installations, launch the Web profile with the plugin installed. Opening Customer acquisition starts the local API and runner. By default, MySQL configuration and the working directory are under `~/.dsh/acquisition/service`, with data in the `acquisition` database. The plugin runs independently of the original CRM services. Live searches require a configured local Codex CLI and network access. Keep the page open while an automated flow runs.

## Customer follow-up

Open Customer management in the sidebar. The customer workspace groups collected leads, the public pool and your customers. Use Replies to review for uncertain replies in the public pool or Follow-ups due for customers whose reminders have come due.

Collected records retain sources and contacts. Edit a record, convert it to a customer, or place it in the public pool. Link a similar profile or create another one. Customers created manually go directly to your list. A public profile shows its history and can be claimed. Returning it requires a reason. Both operations check the ownership version.

Each profile shows notes, reminders, sends and replies, stage changes, and ownership history. Ownership and sales stages are independent. Queued recipients appear as scheduled. A successful send or a manually recorded send moves the record into communication. Subsequent stages include unsuitable, negotiating, and regular, with S/A/B/C ratings for regular customers. Reply filters use delivery logs and matching email headers. The mail integration uses column-level read permissions.

Select a follow-up stage and click **Save record** to apply it. Closing the profile discards the unsaved selection. A stage change alone needs no note. If you also enter a note, the history records the stage change and note separately. Changing the next follow-up time requires a note.

Open a sent message from the follow-up history to view email activity and its status badge: Sent, Failed, Bounced, or Read. Read reflects a recorded open signal. Closing the message returns to the same customer profile.

The follow-up status column shows the latest recorded send outcome for each customer as Sent, Failed, or Read. Bounce details appear in the message history. Company Web reads delivery and click events from the company API. The following callback instructions apply to standalone installations. Geeksend sends request open tracking. To collect opens, set a random 32-character or longer URL-safe `GEEKSEND_WEBHOOK_SECRET` in the acquisition service `env`, restart Harness, and expose only the callback via HTTPS. Register the URL ending in `/local-acquisition/webhooks/geeksend/opened/<secret>` in Geeksend with object `campaign_email` and action `opened`. The receiver matches the task or send identifier and original recipient and stores the first open. The same receiver can subscribe to `replied`. It records the first reply time on a uniquely matched send. The mailbox sync continues to handle reply content and automated reply classification. Send results and bounce reports continue to arrive through the result query and inbox sync, respectively.

When another Harness instance sends through the same Geeksend integration, set `GEEKSEND_ACCEPT_REMOTE_OPENS=true` in the public receiver’s acquisition service `env`. On the sending instance, set `GEEKSEND_OPENS_DATABASE_URL` to the receiver’s acquisition database using TLS with its CA and an account granted SELECT on the `team_id`, `owner_id`, `message_id` and `opened_at` columns of `dsh_geeksend_opens`. Both instances use the same configured owner and team. The public receiver stores the first open using the Geeksend task or send identifier and the original recipient. The sending instance matches these stored times with its local sends. A Geeksend message marked Unread has no recorded open signal.

The public pool uses the same reply judgment for manual and automated messages. When inbox sync links a reply to a system SMTP or Geeksend send, a confirmed human reply moves the customer to the sender’s customer list and sets their stage to In conversation. Automatic replies stay in the public pool. Uncertain replies remain there for review in the follow-up details.

Harness uses the configured business account as the current owner.

### Sending queue

Open the sending queue from the customer workspace. Filter automatic outreach and manual tasks by source, sender, company, recipient or subject. If you select drafts from several tasks, each task keeps its own sender and delivery rules. Check partial results before processing the remaining messages. In Queued, choose Delete next to a message and confirm to cancel it and stop follow-ups to that recipient in that task. Other tasks, recipients and sent mail stay intact. You cannot recall messages already being sent.

In Company Web, run `pnpm start` and sign in. The company API supplies customers, Geeksend verification, public pool reviews and acquisition history. Both workflows use the default or sole enabled company model. You can draft before binding a mailbox in Mail center. You need no Geeksend keys or local writing tools. Enable sending on only one device per account. Drafts and the queue stay on that device.

Open **Sender settings** beside **New customer**. Enter your English name, company name and a one-sentence introduction. All outreach tasks for this account on this device share these details. New and rewritten emails use the introduction as background and the name and company in the signature. Company Web also uses your English name in the From field. Review existing drafts before sending. Rewrite them to apply the new details.

#### Automatic outreach

Open Automatic outreach settings to enable automatic drafting and choose a sender if you have multiple mailboxes. Every minute while the client runs, the queue checks for contacts you collected who have an email address and no prior send. It skips contacts in the public pool, reassigned contacts and those already in another task. Edit or rewrite drafts under Review, then select messages and queue them for delivery. Only addresses marked valid by Geeksend qualify. Losing the company connection, a changed recipient or an unresolved stop check blocks delivery.

Automatic sending starts off. Once enabled, it applies only to newly collected contacts. Earlier contacts and rewritten drafts require review. Automatic outreach settings also control sending during recipient business hours, follow-ups without replies (initially two at two-day intervals) and replies to confirmed human responses. The two follow-up switches independently authorize delivery and start off. The device classifies incoming requests and shares only a category such as pricing or samples with the company model. Review uncertain replies manually. Pausing automatic outreach stops its writing and delivery. Manual tasks run independently.

#### Manual tasks

Select customers in the workspace and choose Create sending task to go straight to the rules. Alternatively, start a new task in the sending queue and choose recipients from collected leads, the public pool or your customers.

Choose a review mode and, in Company Web, a sender. By default, the task generates drafts for you to review and queue. Automatic sending requires separate confirmation. Creating a task filters the queue to that task. Open Manage tasks to view progress, pause or resume tasks. You can create consecutive manual tasks for the same customer and address. Confirming two separate tasks with immediate automatic delivery queues two emails. Each successful send counts separately. Existing drafts still require approval and scheduled follow-ups keep their original timing. Check uncertain delivery results before sending again. Scheduled follow-ups under Queued wait until the displayed time to check delivery conditions.

#### Delivery events

Sent messages match cloud receipts by message ID and recipient. The customer list shows confirmed sends from this device to the selected address. Two emails to one address count as two sends. Select All 2 emails to this address to view them across tasks. Opens, clicks, replies, unsubscribes, complaints and bounces depend on recorded events. A dash indicates no data. Ordinary SMTP delivery may lack Geeksend campaign opens and clicks. Address suppression appears separately. Only unsubscribes or complaints linked to a specific message appear as events on that message.

### Geeksend email verification

For the company verification server or a standalone installation, get credentials from [Geeksend account API settings](https://app.geeksend.com/account/api). Set `GEEKSEND_CLIENT_ID` and `GEEKSEND_CLIENT_SECRET` in the `env` section of `~/.dsh/acquisition/service/config.json` or in the environment that launches Harness, then restart Harness.

The server verifies existing, new and edited addresses. Each team reuses address results for 30 days. Company Web requires valid email addresses and pauses delivery when it cannot confirm ownership, verification or stop signals. Review and resume older tasks after upgrading.

Standalone campaigns retain local Geeksend bindings and verification rules. Company Web sends via local SMTP and shows recent synchronized results in Mail center. Administrators must update the company service and allow acquisition jobs, history and public pool reviews under `/trade-admin/api/business/workbench/`.

## Build

See the [installation guide](../README.md) for setup and port selection. After installation, run `npm --prefix . run build` here to rebuild sidebar assets and `npm --prefix . test` to verify follow-up stages and delivery history.
