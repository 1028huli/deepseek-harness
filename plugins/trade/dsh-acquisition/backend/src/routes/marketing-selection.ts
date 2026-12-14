/** Resolve manual recipient reservations before a new campaign becomes visible to the scheduler. */
import type { CrmStore } from "../store.js";

interface Selection {
  candidateIds: string[];
  recipientOverrides: Record<string, string>;
}

interface DirectoryRow {
  id: string;
  customerId?: string | null;
  recipientEmail?: string;
  emails: string[];
}

type Scope = { owner: string; team: string };

/** Explicitly selected tasks may share a customer and address with these earlier tasks. */
export interface RepeatRecipient {
  id: string;
  email: string;
  previous: string[];
}

/**
 * Run after asynchronous sender checks, immediately before inserting the campaign.
 * @param store Device campaigns, including automatically created drafts.
 * @param user Signed-in local business account.
 * @param selection Selected customers and their preferred recipients.
 * @param rows Company directory from the same read used to check account ownership.
 * @param scope Current company membership when using Company Web.
 * @returns Earlier tasks for each selected address, or a conflict without customer data.
 */
export function planManualSelection(
  store: Pick<CrmStore, "marketingConfigs" | "marketingEnrollments" | "outboundEmailLogs">,
  user: {id: string; teamId: string},
  selection: Selection,
  rows: DirectoryRow[] = [],
  scope?: Scope,
): {conflict?: string; repeatRecipients?: RepeatRecipient[]} {
  const directory = new Map(rows.map(row => [row.id, row]));
  for (const row of rows) {
    const key = "customer:" + row.customerId;
    if (row.customerId && !directory.has(key)) directory.set(key, row);
  }
  function target(id: string, recipient?: string) {
    const row = directory.get(id);
    const customer = row?.customerId ? "customer:" + row.customerId : id;
    const address = typeof recipient === "string" ? recipient : undefined;
    const email = (address || row?.recipientEmail || row?.emails[0] || "").trim().toLowerCase();
    return {id, customer, email};
  }

  const selected = new Map<string, RepeatRecipient>();
  const addresses = new Map<string, RepeatRecipient>();
  for (const id of selection.candidateIds) {
    const {customer, email} = target(id, selection.recipientOverrides[id]);
    if (selected.has(customer) || (email && addresses.has(email))) {
      return {conflict: "本次名单中有重复的客户或邮箱，请去重后重试。"};
    }
    const recipient: RepeatRecipient = {id, email, previous: []};
    selected.set(customer, recipient);
    if (email) addresses.set(email, recipient);
  }
  const reserved = {conflict: "客户或收件地址与已有任务不一致，或该客户需要处理。请到「发送队列」按公司或邮箱筛选。"};
  const uncertain = {conflict: "上一封邮件结果待核对，请先在「发送队列」确认投递结果。"};
  function link(recipient: RepeatRecipient, configId: string) {
    if (!recipient.previous.includes(configId)) recipient.previous.push(configId);
  }
  const entries = new Map<string, CrmStore["marketingEnrollments"]>();
  for (const entry of store.marketingEnrollments) {
    if (entry.teamId !== user.teamId) continue;
    const group = entries.get(entry.configId);
    if (group) group.push(entry);
    else entries.set(entry.configId, [entry]);
  }
  for (const config of store.marketingConfigs) {
    if (config.teamId !== user.teamId || config.ownerId !== user.id) continue;
    const active = ["running", "paused"].includes(config.status);
    const rules: Partial<Selection> & {companyScope?: Scope; letters?: Scope} = JSON.parse(config.configJson);
    const priorScope = config.id.startsWith("letters_") ? rules.letters : rules.companyScope;
    const sameOwner = !scope || (priorScope?.owner === scope.owner && priorScope.team === scope.team);
    for (const entry of entries.get(config.id) || []) {
      const {customer, email} = target(entry.entityId, entry.email);
      const recipient = selected.get(customer);
      if (!recipient && !addresses.has(email)) continue;
      if (entry.status === "send_uncertain") return uncertain;
      const sent = entry.touchCount > 0 && ["waiting", "completed"].includes(entry.status);
      const pending = active && ["pending", "retrying", "sending"].includes(entry.status);
      if (sameOwner && recipient && email && email === recipient.email && (sent || pending || entry.status === "cancelled")) {
        link(recipient, config.id);
      } else if (active) return reserved;
    }
    if (!active) continue;
    // Two submissions can arrive before the scheduler creates either enrollment.
    for (const id of rules.candidateIds || []) {
      const {customer, email} = target(id, rules.recipientOverrides?.[id]);
      const recipient = selected.get(customer);
      if (sameOwner && recipient && email && email === recipient.email) link(recipient, config.id);
      else if (recipient || addresses.has(email)) return reserved;
    }
  }
  for (const log of store.outboundEmailLogs) {
    if (log.teamId !== user.teamId || log.ownerId !== user.id) continue;
    const recipient = addresses.get(log.to.toLowerCase());
    if (!recipient) continue;
    if (log.dispatchStatus === "uncertain" ||
        (log.dispatchStatus === "pending" && !recipient.previous.includes(log.sequenceId || ""))) return uncertain;
  }
  const repeatRecipients = [...selected.values()].filter(item => item.previous.length);
  return repeatRecipients.length ? {repeatRecipients} : {};
}
