/**
 * 发件助手：邮箱提取、目标解析、上班时间、回复检测、千人千面生成、发件人上下文。
 * 供「发件任务」（自动化营销）复用；与具体业务无关的纯发件能力。
 */
import { runCodexSummary } from "../cli-ai.js";
import { getStore } from "../store.js";
import { EngineUnavailableError, chooseEngineRunner, enqueueEngineCliTask, waitForEngineCliTask } from "../ai-engine-service.js";
import { engineCliProfile, readTeamAiEngineSettings } from "../ai-engine-settings.js";
import { buildEmailCliPrompt } from "../ai-engine-prompts.js";
import { getLocalRunnerService } from "../integrations/integration-runtime.js";
import type { CompanyProfile, SessionUser } from "../types.js";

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
  companyIntro?: string;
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
  if (senderProfile.companyIntro) lines.push(`- 公司简介（用作写信背景，请自然融入相关信息）：${senderProfile.companyIntro}`);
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

/** 选择任务负责人自己的 CodeBuddy Runner，供营销的写信和读信复用。 */
export async function marketingCodeBuddy(owner: SessionUser) {
  const service = getLocalRunnerService();
  if (!service) {
    throw new EngineUnavailableError("AI_ENGINE_RUNNER_UNAVAILABLE", "本机 CodeBuddy Runner 服务暂不可用", 503);
  }
  const settings = await readTeamAiEngineSettings(owner.teamId);
  const runners = (await service.runners(owner)).filter(runner =>
    runner.ownerId === owner.id &&
    runner.online &&
    runner.capabilities.includes("workbuddy") &&
    (!settings.runnerId || runner.id === settings.runnerId)
  );
  if (!runners.length) {
    throw new EngineUnavailableError("AI_ENGINE_RUNNER_OFFLINE", "没有在线且支持 CodeBuddy 的本人 Runner，请检查本机连接和 CodeBuddy 登录");
  }
  const choice = chooseEngineRunner(runners, owner, { ...settings, cliAdapter: "workbuddy" });
  return {settings,choice};
}

/** 企业版使用公司模型，回信上下文只包含本机提取的意向类别。 */
export async function personalizeEmail(candidate: { company: string; contact: string }, email: string, owner: SessionUser, senderContext: string, holiday = "", followUp = "", writer: "codex" | "workbuddy" | ((prompt:string)=>Promise<string>) = "workbuddy"): Promise<{ subject: string; body: string }> {
  const holidayHint = holiday
    ? `\n\n节日专题：${holiday}。这是一封节日祝福营销邮件，请在主题和正文中自然体现节日氛围，同时保留开发信的核心诉求（产品/合作、联系方式）。`
    : "";
  const writingPrompt = [
    "Write one personalized B2B email in English, at most 180 words, using only the supplied recipient, sender and correspondence facts.",
    'Return one JSON object with exactly this shape: {"subject":"Email subject","body":"Email body"}.',
    "Use a single line for the subject. Keep paragraph breaks in the body as escaped JSON newlines. Never invent facts or promises.",
    "Do not include HTML, Markdown fences, commentary, or an unsubscribe footer. The writing Skill may guide content and tone, while this JSON format always applies.",
    "Recipient facts: " + JSON.stringify({ company: candidate.company, contact: candidate.contact, email }),
    senderContext + holidayHint + followUp
  ].join("\n\n");
  if (typeof writer==="function")return parseEmail(await writer(writingPrompt));
  if (writer==="codex") {
    const result=await runCodexSummary(writingPrompt,{textOnly:true,timeoutMs:120_000});
    return parseEmail(result.text);
  }
  const {settings,choice} = await marketingCodeBuddy(owner);
  const task = await enqueueEngineCliTask(
    owner,
    choice,
    buildEmailCliPrompt(writingPrompt),
    settings.cliTimeoutSeconds,
    engineCliProfile(settings, "workbuddy")
  );
  // 自动化在后台执行，可以持续等 Runner 完成，不受浏览器 HTTP 请求超时影响。
  const snapshot = await waitForEngineCliTask(owner, task.taskId, Math.min(settings.cliTimeoutSeconds * 1000, 86_400_000), 2_000);
  if (!snapshot || snapshot.status !== "succeeded") {
    throw new Error(snapshot?.errorMessage || `本机 Runner 写信任务未完成（${snapshot?.status || "状态不可用"}）`);
  }
  return parseEmail(snapshot.resultText);
}

function parseEmail(text:string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("写信模型未返回有效的邮件 JSON，请重试");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length !== 2) {
    throw new Error("写信模型必须返回只包含 subject 和 body 的邮件 JSON");
  }
  const fields = parsed as Record<string, unknown>;
  const subject = typeof fields.subject === "string" ? fields.subject.trim() : "";
  const body = typeof fields.body === "string" ? fields.body.trim() : "";
  if (!subject || /[\r\n]/u.test(subject) || !body) {
    throw new Error("写信模型返回的邮件必须包含单行主题和正文");
  }
  return { subject: subject.slice(0, 160), body: body.slice(0, 12_000) };
}
