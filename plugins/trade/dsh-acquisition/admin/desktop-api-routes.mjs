/** Authenticated company administration routes exposed to an API client. */
const identifier = '[A-Za-z0-9_.:@-]{1,128}'
const company = 'companies/' + identifier
const models = '(?:' + company + '/)?models'
const members = company + '/members'
const arkKeys = '(?:platform|' + company + ')/ark-keys'
const arkKey = arkKeys + '/(?:seedream|seedance)'
const business = 'business/(?:customers|directory|runs)'
const dashboard = 'business/dashboard'

const operations = {
  GET: ['overview', 'platform/members', models, arkKeys, business, 'business/customers/' + identifier, 'operations/(?:plan|progress)'],
  POST: ['companies', company + '/admin', members, members + '/' + identifier + '/reset-password',
    models, 'model-chat', 'business/customers', 'business/runs'],
  PATCH: ['account', company + '/seats', members + '/' + identifier, models + '/' + identifier,
    'business/(?:customers|directory)/' + identifier],
  PUT: [models + '/default', 'operations/plan', arkKey],
  DELETE: [models + '/' + identifier, arkKey],
}

const matchers = new Map(Object.entries(operations).map(([method, paths]) => [
  method, new RegExp('^(?:' + paths.join('|') + ')$'),
]))

/** Accept a company API method and path after decoding neither caller-supplied segments nor query parameters. */
export function companyApiAllowed(method, path) {
  return (method === 'GET' && path === dashboard) || (matchers.get(method)?.test(path) ?? false)
}

/** Match only the management paths at the public HTTPS gateway. The origin still authorizes each method and actor. */
export const companyApiGatewayPattern = '^/trade-admin/api/(?:' + [...new Set(Object.values(operations).flat())].join('|') + ')$'

/** Public path for the read-only company dashboard. */
export const companyDashboardApiPath = '/trade-admin/api/' + dashboard
