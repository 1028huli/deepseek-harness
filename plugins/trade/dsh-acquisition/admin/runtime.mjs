import { createRequire } from 'node:module'

const require = createRequire(new URL('../runtime/package.json', import.meta.url))
const { tsImport } = require('tsx/esm/api')
const load = (path) => tsImport('../runtime/backend/src/' + path, import.meta.url)
export { createPool, express, rateLimit, z } from './http-dependencies.mjs'
export const { aggregateReplyStats } = await load('development-email-reply-stats.ts')
export const { journeyStats, deriveImapHost } = await load('mail-center.ts')
export const { verifyPassword, hashPassword } = await load('auth.ts')
export const { createPlatformOperationsService } = await load('iam/platform-operations-service.ts')
export const { createIamManagementService } = await load('iam/iam-management-service.ts')
export const { ensureIamFoundationSchema } = await load('iam/iam-foundation.ts')
export const { loadIamCapabilitySnapshot } = await load('iam/iam-capabilities.ts')
export const { ensureDirectorySchema, profileData, writeCompanyProfiles } =
  await load('company-directory.ts')
export const { extractEvidence } = await load('website-probe.ts')
export const { createProviderHttpClient, setProviderHttpTestTransport } =
  await load('provider-http-client.ts')
export const { getProvider, probableOfficialWebsite } = await load('lead-providers.ts')
export const { getDomain } = require('tldts')
export const { load: loadHtml } = require('cheerio')
export const robotsParser = require('robots-parser')
export const { isForbiddenNetworkHostname } = await load('provider-network-security.ts')

/** Eligibility predicate for user alias u in trade sign-in and model requests. */
export const activeTradeAccount = `u.status='active' AND ((u.role='super_admin' AND EXISTS(
  SELECT 1 FROM platform_operators o WHERE o.user_id=u.id AND o.status='active'))
  OR (u.role<>'super_admin' AND EXISTS(SELECT 1 FROM tenant_memberships m JOIN tenants t ON t.id=m.tenant_id
    WHERE m.user_id=u.id AND m.tenant_id=u.team_id AND m.status='active' AND t.status IN ('active','trial'))))`
