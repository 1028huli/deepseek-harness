/**
 * 发件助手：邮箱提取、目标解析、上班时间、回复检测、千人千面生成、发件人上下文。
 * 供「发件任务」（自动化营销）复用；与具体业务无关的纯发件能力。
 */
import { getStore } from "../store.js";
import { runCliSummary } from "../cli-ai.js";
import { buildMailPersonalizePrompt } from "../mail-center.js";
import type { CompanyProfile } from "../types.js";

const EMAIL_RE = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}/i;
const BUSINESS_START = 9;
const BUSINESS_END = 18;

export function firstEmail(value: string): string {
  const match = String(value || "").match(EMAIL_RE);
  return match ? match[0].toLowerCase() : "";
}

export function candidateEmail(candidate: { contactInfo: string; extractedContacts?: Array<{ emails?: string[] }> }): string {
  const direct = firstEmail(candidate.contactInfo);
  if (direct) return direct;
  for (const person of candidate.extractedContacts || []) {
    for (const email of person.emails || []) {
      const e = firstEmail(email);
      if (e) return e;
    }
  }
  return "";
}

export function customerEmail(customer: { email?: string; acquisitionContacts?: Array<{ emails?: string[] }> }): string {
  const direct = firstEmail(customer.email || "");
  if (direct) return direct;
  for (const person of customer.acquisitionContacts || []) {
    for (const email of person.emails || []) {
      const e = firstEmail(email);
      if (e) return e;
    }
  }
  return "";
}

/** 解析选中的条目：支持采集总表候选、我的客户、公海池（含未建档的 customer: 前缀）。 */
export function resolveOutreachTarget(store: ReturnType<typeof getStore>, ownerId: string, candidateId: string): { company: string; contact: string; email: string; country: string } | null {
  if (candidateId.startsWith("customer:")) {
    const customer = store.customers.find((c) => c.id === candidateId.slice("customer:".length) && c.poolStatus === "public");
    if (!customer) return null;
    return { company: customer.company, contact: customer.contact || "", email: customerEmail(customer), country: customer.country || "" };
  }
  const candidate = store.websiteOpportunities.find((c) => c.id === candidateId);
  if (!candidate) return null;
  const owned = candidate.ownerId === ownerId;
  const publicPool = candidate.customerId
    ? store.customers.some((c) => c.id === candidate.customerId && c.poolStatus === "public")
    : false;
  if (!owned && !publicPool) return null;
  return { company: candidate.company, contact: candidate.contact || "", email: candidateEmail(candidate), country: candidate.country || "" };
}

/** 国家 → IANA 时区（常见外贸国家；未列出的按「当地 9–18 点在班」处理，不阻断）。 */
const COUNTRY_TZ: Record<string, string> = {
  "美国": "America/New_York", "加拿大": "America/Toronto", "墨西哥": "America/Mexico_City", "巴西": "America/Sao_Paulo",
  "英国": "Europe/London", "德国": "Europe/Berlin", "法国": "Europe/Paris", "意大利": "Europe/Rome", "西班牙": "Europe/Madrid",
  "荷兰": "Europe/Amsterdam", "俄罗斯": "Europe/Moscow", "土耳其": "Europe/Istanbul",
  "中国": "Asia/Shanghai", "日本": "Asia/Tokyo", "韩国": "Asia/Seoul", "印度": "Asia/Kolkata",
  "阿联酋": "Asia/Dubai", "新加坡": "Asia/Singapore", "泰国": "Asia/Bangkok", "越南": "Asia/Ho_Chi_Minh",
  "马来西亚": "Asia/Kuala_Lumpur", "印度尼西亚": "Asia/Jakarta", "澳大利亚": "Australia/Sydney", "新西兰": "Pacific/Auckland",
  "南非": "Africa/Johannesburg", "埃及": "Africa/Cairo"
};

export function isBusinessHours(country: string, timezoneWindows?: Array<{ tz: string; start: number; end: number }>): boolean {
  const tz = COUNTRY_TZ[String(country || "").trim()];
  if (!tz) return true;
  const win = timezoneWindows?.find((w) => w.tz === tz);
  const start = win?.start ?? BUSINESS_START;
  const end = win?.end ?? BUSINESS_END;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "numeric", hour12: false }).formatToParts(new Date());
    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    return Number.isFinite(hour) && hour >= start && hour < end;
  } catch {
    return true;
  }
}

export function hasReplied(store: ReturnType<typeof getStore>, email: string): boolean {
  const target = email.toLowerCase();
  return store.outboundEmailLogs.some((log) => (log.to || "").toLowerCase() === target && log.repliedAt);
}

/** 发件人身份（账号级 + 发件邮箱池覆盖后）里千人千面签名落款用得到的字段。 */
export interface SenderIdentity {
  name?: string;
  emailSenderName?: string;
  outboundEmail?: string;
  emailSignature?: string;
}

/** 发件人/公司资料字段集（发件任务与营销规则共用）。 */
export interface SenderProfileLike {
  senderName?: string;
  senderSignature?: string;
  companyName?: string;
  productSummary?: string;
  phone?: string;
  website?: string;
  companyEmail?: string;
}

/** 把已配置的发件人身份 + 卖方档案注入生成 prompt：规则级覆盖优先，其次回落发件邮箱池/卖方档案。 */
export function buildSenderContext(senderProfile: SenderProfileLike, sender: SenderIdentity | null, companyProfile: CompanyProfile | null): string {
  const name = (senderProfile.senderName || sender?.emailSenderName || sender?.name || "").trim();
  const fromEmail = sender?.outboundEmail?.trim() || "";
  const signature = (senderProfile.senderSignature || sender?.emailSignature || "").trim();
  const company = (senderProfile.companyName || companyProfile?.companyName || "").trim();
  const product = (senderProfile.productSummary || companyProfile?.productSummary || "").trim();
  const phone = (senderProfile.phone || companyProfile?.phone || "").trim();
  const website = (senderProfile.website || companyProfile?.website || "").trim();
  const companyEmail = (senderProfile.companyEmail || companyProfile?.email || fromEmail).trim();
  const lines: string[] = [];
  if (name) lines.push(`- 发件人姓名：${name}`);
  if (fromEmail) lines.push(`- 发件邮箱：${fromEmail}`);
  if (company) lines.push(`- 公司名称：${company}`);
  if (product) lines.push(`- 主营产品：${product}`);
  if (phone) lines.push(`- 公司电话：${phone}`);
  if (website) lines.push(`- 公司官网：${website}`);
  if (companyEmail) lines.push(`- 公司邮箱：${companyEmail}`);
  if (signature) lines.push(`- 签名落款：${signature}`);
  if (!lines.length) return "";
  return [
    "",
    "发件人资料（写签名落款、公司名、主营产品、联系方式时直接用下列信息，不要写成 [待确认]）：",
    ...lines,
    "- 未列出的信息（例如认证资质）不要在正文提及，不要编造，也不要写 [待确认]。"
  ].join("\n");
}

/** 千人千面：复用 buildMailPersonalizePrompt（草稿为空=从零写），生成主题+正文。holiday 非空时生成节日专题祝福营销邮件。followUp 非空时生成跟进邮件（延续对话）。 */
export async function personalizeEmail(candidate: { company: string; contact: string }, email: string, teamId: string, senderContext: string, holiday = "", followUp = ""): Promise<{ subject: string; body: string }> {
  const prompt = buildMailPersonalizePrompt({
    to: email,
    company: candidate.company,
    contact: candidate.contact || "",
    content: "",
    lang: "en",
    research: null
  });
  const holidayHint = holiday
    ? `\n\n节日专题：${holiday}。这是一封节日祝福营销邮件，请在主题和正文中自然体现节日氛围，同时保留开发信的核心诉求（产品/合作、联系方式）。`
    : "";
  const result = await runCliSummary(prompt + senderContext + holidayHint + followUp, { timeoutMs: 100_000, teamId });
  const text = result.text.trim();
  const subjectMatch = text.match(/^Subject:\s*(.+)$/m);
  const subject = subjectMatch ? subjectMatch[1].trim() : `开发信 · ${candidate.company}`;
  const body = text.replace(/^Subject:\s*.+\n*/m, "").trim() || text;
  return { subject, body };
}
