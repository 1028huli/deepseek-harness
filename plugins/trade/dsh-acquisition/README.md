# Customer acquisition

English | [中文](README.zh.md)

This Web sidebar plugin includes lead search, customer research, and customer management. Automated flows finish after lead search and research. Open a completed task to review its customers and reports. Customers drafts first-contact emails and Mail center sends them and receives replies. Page templates, styles, and business logic are under `runtime/frontend`, with the API and runner under `runtime/backend` and `runtime/goodjob-runner`. The frontend mounts in the Harness main panel using Shadow DOM and calls the same-origin `/local-acquisition/` endpoint.

## Local operation

Launch the Web profile with the plugin installed. The first-contact email worker starts the local API when the Web profile runs. The first request and the runner wait until the API is listening. By default, MySQL configuration and the working directory are under `~/.dsh/acquisition/service`, with data in the `acquisition` database. The plugin runs independently of the original CRM services. Live searches require a configured local Codex CLI and network access. Keep the page open while an automated flow runs. Pausing stops the flow from starting new work. The task shows “正在暂停” while work already in progress finishes, then “已暂停” when you can continue from the saved step.

## Customer follow-up

Open Customers to switch between collected leads, the public pool, and your customers. Collected records retain sources and contacts. New customers from manual searches and automated flows belong to the task owner and appear in both the collected list and My customers, even without email. Collecting a linked customer again preserves its current ownership, including public pool membership. Link a similar profile or create another one. Customers created manually go directly to your list. A public profile shows its history and can be claimed. Returning it requires a reason. Both operations check the ownership version.

Each profile shows notes, reminders, sends and replies, stage changes, and ownership history. Mark an unsuitable customer to keep that decision on your list. If you cannot win the customer yourself, select the handoff option and confirm the reason to return the customer to the public pool for another owner. Queued recipients appear as scheduled. A successful send or a manually recorded send moves the record into communication. Subsequent stages include unsuitable, negotiating, and regular, with S/A/B/C ratings for regular customers. Reply filters use delivery logs and matching email headers. The mail integration uses column-level read permissions.

Harness uses the configured business account as the current owner.

## First-contact emails

While the Web service runs, Customers drafts a first email for each collected customer owned by the current account who has an email address and has yet to receive or queue an email. Customers without an address stay in the collected list and qualify when an address is added. Repeated collection uses one draft per customer and the first available address. The writer uses company and customer details and available research with the configured email model or the local Codex CLI.

Open email settings to select the built-in writing skill or import a UTF-8 Markdown instruction file of up to 32 KB. Subsequent drafts use the saved skill. Automatic sending defaults to off. The draft editor shows the collected business, contact and website beside the email, with the latest available research, opportunities and source links. On narrow screens, expand the customer background above the subject. Edit and select one or more drafts in the pending list to queue them manually. With automatic sending enabled, newly generated drafts enter the queue automatically. Previously queued mail continues and existing drafts remain available for manual selection.

After changing the writing skill, use **Rewrite** beside the queue action to regenerate selected first-contact drafts. With no selection it includes drafts across all pages. Confirm the count and skill before starting. Rewrites use the skill saved at submission and return to drafts for review, including when automatic sending is on. If writing fails, the previous subject and body remain available.

Filter the pending list to see queued, sent and failed emails. Set mailbox limits in [Mail center](../dsh-mail-center/README.md). Retry a failed draft, or check Mail center when a delivery has an uncertain outcome. The collected list shows delivery and reply status.

## Sending policy

In Customers, open Sending policy next to first-contact settings. Each switch starts off. Local-time sending holds queued emails until Monday–Friday, 08:00–10:00 or 13:00–15:00 in the customer’s IANA time zone. Company directory and website address evidence supply the location. Unresolved addresses wait in the queue until the owner sets a time zone in the customer’s follow-up details.

Enable reply follow-up to answer newly observed customer replies in the original thread. Enable no-reply follow-up to send up to two additional messages by default, two weekdays after each actual delivery. The interval and round limit are configurable. Weekdays exclude Saturday and Sunday. When no zone is available and local-time sending is off, the interval uses Beijing time. Each workflow has its own built-in skill or imported UTF-8 Markdown instructions (up to 32 KB). Turning off a workflow pauses its queue. A reply stops the no-reply series. Follow-ups use the original sender and count toward its daily mailbox limit.

## Build

See the [installation guide](../README.md) for setup and port selection. After installation, run `npm --prefix . run build` here to rebuild sidebar assets and `npm --prefix . test` to verify follow-up stages and delivery history.
