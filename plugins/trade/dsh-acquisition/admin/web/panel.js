import { publishTradeAccount, subscribeTradeAccount } from './account-client.js'
import { displaySignIn, setSigningIn, showPassword, signInError } from './sign-in-page.js'

const query = new URLSearchParams(window.location.search)
const entry = query.get('section')
const embeddedManagement = entry === 'management' && window.parent !== window
let initialDashboardCustomer = entry === 'dashboard' ? query.get('customer') : null
let initialDashboardMail = entry === 'dashboard' ? query.get('mail') : null
const loginPage = '/trade-admin/login'
const atLogin = ['/', '/index.html', loginPage].includes(window.location.pathname)

const el = (id) => document.getElementById(id)
const content = el('content'),
  login = el('login'),
  dialog = el('dialog'),
  editor = el('editor')
let selected = '',
  saveForm
let area = '',
  platformModels = false,
  staffPage = 1,
  staffQuery = '',
  renderVersion = 0
let chatMessages = [],
  activeModel = '',
  chatPending = false,
  chatSession = 0
let disposeDashboard
const node = (tag, text, cls) => {
  const item = document.createElement(tag)
  if (text !== undefined) item.textContent = text
  if (cls) item.className = cls
  return item
}
function notice(message = '') {
  const active = login.hidden ? el('notice') : el('signinError')
  const inactive = login.hidden ? el('signinError') : el('notice')
  inactive.hidden = true
  active.textContent = message
  active.hidden = !message
}
function loggedOut() {
  document.documentElement.classList.remove('embedded-management')
  disposeDashboard?.()
  disposeDashboard = undefined
  selected = ''
  area = ''
  platformModels = false
  staffPage = 1
  staffQuery = ''
  chatMessages = []
  activeModel = ''
  chatPending = false
  chatSession++
  renderVersion++
  content.hidden = true
  login.hidden = false
  displaySignIn()
  showPassword(false)
  el('logout').hidden = true
  el('user').textContent = ''
  el('workspace').textContent = ''
  el('areas').replaceChildren()
  el('rows').replaceChildren()
  if (dialog.open) dialog.close()
}
async function api(path, method = 'GET', body, owner, signal) {
  const version = renderVersion
  const response = await fetch('/trade-admin/api/' + path, {
    method,
    signal,
    headers: {
      ...(body && { 'content-type': 'application/json', 'x-trade-request': '1' }),
      ...(owner && { 'x-trade-key-owner': owner }),
    },
    body: body && JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) {
    if (response.status === 401 && version === renderVersion) loggedOut()
    throw Error(result.message || '后台请求失败')
  }
  return result
}
function run(fn) {
  return async () => {
    try {
      notice()
      await fn()
    } catch (error) {
      notice(error.message)
    }
  }
}
function button(text, fn) {
  const b = node('button', text)
  b.onclick = run(fn)
  return b
}
function row(title, detail, metric, actions) {
  const line = node('div', undefined, 'row'),
    label = node('div')
  label.append(node('div', title, 'row-name'), node('div', detail, 'sub'))
  const controls = node('div', undefined, 'actions')
  controls.append(...actions)
  line.append(label, node('span', metric, 'row-metric'), controls)
  el('rows').append(line)
}
const field = (key, label, type, options = {}) => ({ key, label, type, ...options })
const loginField = (value = '') =>
  field('email', '登录账号', 'text', {
    value, maxLength: 180, placeholder: '用户名、手机号或邮箱', autocapitalize: 'none', spellcheck: false,
    pattern: '[^\\s\\p{Cc}\\p{Cf}]+', title: '账号不能包含空格或控制字符',
  })
const identity = [
  field('name', '姓名', 'text', { maxLength: 100 }),
  loginField(),
  field('password', '初始密码（至少 6 位）', 'password', { minLength: 6, maxLength: 128 }),
]
const seatField = (value) =>
  field('seatLimit', '启用人数上限（含公司管理员）', 'number', { min: 1, max: 10000, value })
function form(title, fields, submit, { label = '保存', details, busy = '正在保存…' } = {}) {
  const save = editor.querySelector('button.primary')
  save.textContent = label
  save.hidden = !submit
  save.dataset.busy = busy
  el('cancel').textContent = submit ? '取消' : '关闭'
  editor.querySelector('h2').textContent = title
  el('fields').replaceChildren()
  el('formError').textContent = ''
  if (details) el('fields').append(details)
  for (const { key, label, type, choices, required = true, ...attributes } of fields) {
    const wrap = node('label', label),
      input = node(choices ? 'select' : type === 'textarea' ? 'textarea' : 'input')
    if (choices) for (const choice of choices) input.add(new Option(choice.name, choice.id))
    else if (type !== 'textarea') {
      input.type = type
      input.autocomplete = type === 'password' ? 'new-password' : 'off'
    }
    Object.assign(input, attributes, { name: key, required })
    wrap.append(input)
    el('fields').append(wrap)
  }
  saveForm = submit
  dialog.showModal()
}
editor.onsubmit = async (e) => {
  e.preventDefault()
  const save = editor.querySelector('button.primary')
  if (!saveForm || save.disabled) return
  const label = save.textContent
  save.disabled = true
  save.textContent = save.dataset.busy
  el('formError').textContent = ''
  el('cancel').disabled = true
  let result
  try {
    result = await saveForm(Object.fromEntries(new FormData(editor)))
  } catch (error) {
    if (dialog.open) el('formError').textContent = error.message
    else notice(error.message)
    return
  } finally {
    save.disabled = false
    save.textContent = label
    el('cancel').disabled = false
  }
  if (!dialog.open) return
  dialog.close()
  if (result?.credential) showCredential(result.credential)
  await run(reload)()
}
el('cancel').onclick = () => dialog.close()
dialog.addEventListener('cancel', (event) => {
  if (el('cancel').disabled) event.preventDefault()
})
dialog.addEventListener('close', () => {
  if (dialog.open) return
  saveForm = undefined
  el('fields').replaceChildren()
})
function showCredential({ email, password, created }) {
  const details = node('div', undefined, 'facts')
  details.append(node('p', '请在关闭前复制密码，之后可重新设置。'))
  for (const [label, value] of [
    ['登录账号', email],
    [created ? '初始密码' : '新密码', password],
  ]) {
    const wrap = node('label', label)
    const input = node('input')
    Object.assign(input, { value, readOnly: true, autocomplete: 'off' })
    input.addEventListener('focus', () => input.select())
    wrap.append(input)
    details.append(wrap)
  }
  form(created ? '账号已创建' : '密码已重置', [], undefined, { details })
}
function createMemberForm(title, fields, path, showLogin) {
  form(title, fields, async (data) => {
    await api(path, 'POST', data)
    if (showLogin)
      return {
        credential: {
          email: data.email.trim().toLowerCase(),
          password: data.password,
          created: true,
        },
      }
  })
}
function resetPassword(path, member) {
  const details = node('div', undefined, 'facts')
  details.append(node('p', member.email), node('p', '重置后旧密码和现有登录会话立即失效。'))
  form(
    '重置密码 · ' + member.name,
    [field('password', '新密码（至少 6 位，留空自动生成）', 'password', {
      required: false, minLength: 6, maxLength: 128,
    })],
    async ({ password }) => ({
      credential: await api(path + '/members/' + member.id + '/reset-password', 'POST',
        password ? { password } : {}),
    }),
    { details, label: '重置密码', busy: '正在重置…' },
  )
}
function editMemberLogin(path, member) {
  form(
    '修改登录账号 · ' + member.name,
    [loginField(member.email)],
    ({ email }) => api(path + '/members/' + member.id, 'PATCH', { email }),
    { details: node('p', '保存后该成员需要使用新账号重新登录。', 'facts') },
  )
}
function action(text, fn) {
  el('primary').textContent = text
  el('primary').hidden = false
  el('primary').onclick = run(fn)
}
function createCompany() {
  form(
    '开通公司',
    [
      field('name', '公司名称', 'text', { minLength: 2, maxLength: 200 }),
      field('code', '公司编码（小写字母、数字、短横线）', 'text', {
        pattern: '[a-z0-9][a-z0-9\\-]{1,62}',
      }),
      seatField(10),
    ],
    (data) => api('companies', 'POST', { ...data, seatLimit: Number(data.seatLimit) }),
  )
}
const areas = {
  customers: '客户管理',
  knowledge: '知识库',
  chat: '模型对话',
  models: '模型设置',
  directory: '客户公司资料',
  runs: '自动化获客',
  members: '员工管理',
}
function navigation(data) {
  const menu = el('areas')
  const platform = data.actor.role === 'super_admin'
  const title = platform ? '平台管理' : data.actor.role === 'admin' ? '企业工作台' : '员工工作台'
  document.title = title + ' · 天成教育'
  el('workspace').textContent = data.workspaceName || '平台管理'
  const tabs = platform
    ? { companies: '公司管理', staff: '所有员工', account: '账号设置' }
    : entry === 'management'
      ? { members: '员工管理', ark: '火山技能密钥', account: '账号设置' }
      : { ...(data.dashboard && {dashboard:'业务看板'}), ...(data.operations && {operations:'经营看板'}),
        ...areas, ...(data.actor.role === 'admin' && { ark: '火山技能密钥' }), account: '账号设置' }
  if (area === 'dashboard' && !data.dashboard) area = ''
  if (area === 'operations' && !data.operations) area = ''
  if (!area) {
    if (platform) area = entry === 'staff' ? 'staff' : 'companies'
    else if (entry === 'models') area = 'models'
    else if ((entry === 'staff' || entry === 'management') && data.company) area = 'members'
    else if (entry === 'runs') area = 'runs'
    else if (entry === 'customers') area = 'customers'
    else if (entry === 'knowledge' && !data.apiClient) area = 'knowledge'
    else if (entry === 'operations' && data.operations) area = 'operations'
    else area = data.dashboard ? 'dashboard' : 'customers'
  }
  menu.hidden = false
  menu.replaceChildren(
    ...Object.entries(tabs)
      .filter(([key]) => (key !== 'members' || data.company)
        && (!data.apiClient || key !== 'knowledge'))
      .map(([key, name]) => {
        const tab = button(name, async () => {
          if (platform) {
            selected = ''
            platformModels = false
          }
          area = key
          await reload()
        })
        tab.setAttribute('aria-pressed', key === (area === 'companyArk' ? 'companies' : area) ? 'true' : 'false')
        return tab
      }),
  )
}
async function renderArkKeys(version, actor, company) {
  const platform = !company
  const scopeLabel = platform ? '平台账号' : company.name
  const endpoint = platform ? 'platform/ark-keys' : 'companies/' + encodeURIComponent(company.id) + '/ark-keys'
  if (!platform) {
    el('title').textContent = '火山技能密钥'
    el('summary').textContent = scopeLabel + ' · 本公司成员运行技能时使用'
  }
  const status = await api(endpoint)
  if (version !== renderVersion) return
  for (const [skill, label] of [['seedream', 'Seedream 图片生成'], ['seedance', 'Seedance 视频生成']]) {
    const configured = status[skill]
    const path = endpoint + '/' + skill
    const actions = [button(configured ? '更换密钥' : '配置密钥', () =>
      form(label + ' · ' + scopeLabel, [
        field('apiKey', '火山方舟 Agent Plan 密钥', 'password', { maxLength: 3000, placeholder: 'ark-…' }),
      ], (data) => api(path, 'PUT', data, actor.id)),
    )]
    if (configured) actions.push(button('移除密钥', () =>
      form('移除' + label + '密钥', [], () => api(path, 'DELETE', {}, actor.id),
        { label: '移除', details: node('p', scopeLabel + '将无法使用这项技能，直到重新配置密钥。') }),
    ))
    row(label, platform ? '火山技能密钥 · 仅此平台账号使用' : '火山方舟 Agent Plan',
      configured ? '已配置' : '未配置', actions)
  }
}
async function renderAccount(version) {
  el('title').textContent = '账号设置'
  el('summary').textContent = '正在读取…'
  const actor = await api('account')
  if (version !== renderVersion) return
  el('summary').textContent = actor.companyName || '平台账号'
  row(actor.name, actor.login, '', [
    ...(window.parent !== window ? [button('我的模型', () => openModels())] : []),
    button('修改账号或密码', () =>
      form(
        '修改账号或密码',
        [
          ...(actor.canChangeLogin
            ? [loginField(actor.login)]
            : []),
          field('currentPassword', '当前密码', 'password', {
            maxLength: 128,
            autocomplete: 'current-password',
          }),
          field('newPassword', '新密码（至少 6 位，留空保留）', 'password', {
            minLength: 6,
            maxLength: 128,
            required: false,
          }),
        ],
        async (input) => {
          const { newPassword, ...rest } = input
          await api('account', 'PATCH', { ...rest, ...(newPassword ? { newPassword } : {}) })
          publishTradeAccount()
        },
      ),
    ),
  ])
}

function openModels(companyId) {
  window.parent.postMessage({ type: 'trade-admin:open-models', companyId }, window.location.origin)
}
const roleLabel = { admin: '公司管理员', manager: '销售经理', sales: '业务员' }
function memberActions(member, path, canManageLogin, actor) {
  if (member.id === actor.id || member.status === 'deleted') return []
  const active = member.status === 'active',
    status = active ? 'suspended' : 'active'
  const actions = []
  if (canManageLogin) actions.push(
    button('修改登录账号', () => editMemberLogin(path, member)),
    button('重置密码', () => resetPassword(path, member)),
  )
  actions.push(
    button(active ? '停用' : '启用', () =>
      form((active ? '停用' : '启用') + ' · ' + member.name, [], () =>
        api(path + '/members/' + member.id, 'PATCH', { status }),
      ),
    ),
  )
  return actions
}
async function renderStaff(data, version) {
  el('title').textContent = '所有员工'
  el('summary').textContent = '正在读取…'
  const query = new URLSearchParams({ page: staffPage, q: staffQuery })
  const { total, page, pageSize, rows } = await api('platform/members?' + query)
  if (version !== renderVersion) return
  el('summary').textContent = '共 ' + total + ' 人'
  const filter = node('form', undefined, 'staff-filter')
  const name = node('label', '搜索公司、姓名或登录账号')
  const input = node('input')
  input.type = 'search'
  input.maxLength = 120
  input.value = staffQuery
  name.append(input)
  const search = node('button', '搜索')
  filter.append(name, search)
  filter.onsubmit = (event) => {
    event.preventDefault()
    staffQuery = input.value.trim()
    staffPage = 1
    void run(reload)()
  }
  el('rows').append(filter)
  for (const member of rows)
    row(
      member.name,
      detailText([member.companyName, member.email]),
      detailText([roleLabel[member.role], member.status === 'active' ? '启用' : '停用']),
      memberActions(member, 'companies/' + member.teamId, true, data.actor),
    )
  if (!rows.length) el('rows').append(node('div', '没有符合条件的员工', 'empty'))
  if (total > pageSize || page > 1) {
    const previous = button('上一页', async () => {
      staffPage--
      await reload()
    })
    const next = button('下一页', async () => {
      staffPage++
      await reload()
    })
    previous.disabled = page <= 1
    next.disabled = page * pageSize >= total
    const controls = node('div', undefined, 'staff-filter')
    controls.append(previous, node('span', '第 ' + page + ' 页'), next)
    el('rows').append(controls)
  }
}
const options = (values) => values.map((value) => ({ name: value, id: value }))
const stages = ['待跟进', '沟通中', '已成交', '不合适']
const detailText = (values) => values.filter(Boolean).join(' · ')
const targetLink = (url, label) => {
  const link = node('a', label || url)
  if (/^https?:\/\//i.test(url)) {
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
  return link
}
function facts(record, extras = []) {
  const list = node('div', undefined, 'facts')
  if (record.website) list.append(targetLink(record.website))
  const fields = [...extras, record.country, record.email, record.phone].filter(Boolean)
  if (fields.length) list.append(node('p', fields.join(' · ')))
  return list
}
const modelFields = (row) => [
  field('name', '显示名称', 'text', { maxLength: 100, value: row?.name || '' }),
  field('baseUrl', 'API 地址（HTTPS）', 'url', {
    maxLength: 1000,
    placeholder: 'https://api.example.com/v1',
    value: row?.baseUrl || '',
  }),
  field('model', '模型 ID', 'text', { maxLength: 200, value: row?.model || '' }),
  field('apiKey', row ? 'API 密钥（留空保留当前密钥）' : 'API 密钥', 'password', {
    maxLength: 3000,
    required: !row,
  }),
  field('enabled', '状态', 'select', {
    choices: [
      { id: 'true', name: '启用' },
      { id: 'false', name: '停用' },
    ],
    value: row?.enabled === false ? 'false' : 'true',
  }),
]
function editModel(path, row) {
  form(row ? '编辑模型 · ' + row.name : '添加模型提供商', modelFields(row), (payload) => {
    const { apiKey, enabled, ...rest } = payload
    return api(row ? path + '/' + row.id : path, row ? 'PATCH' : 'POST', {
      ...rest,
      enabled: enabled === 'true',
      ...(apiKey.trim() ? { apiKey } : {}),
    })
  })
}
async function renderModels(version, team) {
  const path = team ? 'companies/' + team.id + '/models' : 'models'
  el('title').textContent = team ? team.name + ' · 公司模型' : '模型设置'
  el('summary').textContent = '正在读取…'
  const { rows } = await api(path)
  if (version !== renderVersion) return
  el('summary').textContent = team
    ? '设为公司默认的模型会自动用于本公司员工的新对话。'
    : '新对话优先使用平台配置的公司默认模型。你也可以添加仅自己使用的 API。'
  action(team ? '添加公司模型' : '添加模型提供商', () => editModel(path))
  for (const item of rows) {
    const actions =
      item.scope === 'personal' || team
        ? [
            ...(team && item.enabled && !item.isDefault
              ? [button('设为公司默认', async () => {
                  await api(path + '/default', 'PUT', { modelId: item.id })
                  await reload()
                })]
              : []),
            button('编辑', () => editModel(path, item)),
            button('删除', () =>
              form('删除模型 · ' + item.name, [], () => api(path + '/' + item.id, 'DELETE', {}), {
                label: '确认删除',
              }),
            ),
          ]
        : []
    row(
      item.name,
      detailText([item.isDefault ? '公司默认' : item.scope === 'company' ? '公司提供' : '个人配置', item.model]),
      item.enabled ? '启用' : '停用',
      actions,
    )
  }
  if (!rows.length) el('rows').append(node('div', '暂无模型', 'empty'))
}
async function renderChat(version) {
  el('title').textContent = '模型对话'
  el('summary').textContent = '正在读取…'
  const { rows } = await api('models')
  if (version !== renderVersion) return
  const models = rows.filter((row) => row.enabled)
  el('summary').textContent = ''
  if (!models.length) {
    el('rows').append(
      node('div', '暂无可用模型。可在模型设置添加个人模型，或联系平台开通公司模型。', 'empty'),
    )
    action('打开模型设置', async () => {
      area = 'models'
      await reload()
    })
    return
  }
  const box = node('section', undefined, 'chat-box')
  const transcript = node('div', undefined, 'chat-transcript')
  transcript.setAttribute('aria-live', 'polite')
  function showTranscript() {
    transcript.replaceChildren()
    for (const message of chatMessages) {
      const item = node('article', undefined, 'chat-message')
      item.append(
        node('strong', message.role === 'user' ? '你' : '模型'),
        node('div', message.content),
      )
      transcript.append(item)
    }
    if (chatPending) transcript.append(node('div', '正在等待模型回复…', 'sub'))
    if (!chatMessages.length) transcript.append(node('div', '输入一条消息开始对话', 'sub'))
    transcript.scrollTop = transcript.scrollHeight
  }
  const composer = node('form', undefined, 'chat-composer')
  const modelLabel = node('label', '模型')
  const picker = node('select')
  picker.required = true
  picker.add(new Option('请选择模型', '', true, true))
  for (const model of models)
    picker.add(
      new Option(model.name + ' · ' + (model.isDefault ? '公司默认' : model.scope === 'company' ? '公司' : '个人'), model.id),
    )
  const defaultModelId = models.find((model) => model.isDefault)?.id || ''
  picker.value = models.some((model) => model.id === activeModel) ? activeModel : defaultModelId
  activeModel = picker.value
  modelLabel.append(picker)
  const promptLabel = node('label', '消息')
  const prompt = node('textarea')
  Object.assign(prompt, { required: true, maxLength: 12000, rows: 3, placeholder: '输入消息' })
  promptLabel.append(prompt)
  const controls = node('div', undefined, 'actions')
  const send = node('button', '发送', 'primary')
  const clear = node('button', '清空对话')
  clear.type = 'button'
  clear.onclick = () => {
    chatMessages = []
    picker.value = defaultModelId
    activeModel = picker.value
    notice()
    showTranscript()
  }
  picker.disabled = send.disabled = clear.disabled = chatPending
  controls.append(send, clear)
  composer.append(modelLabel, promptLabel, controls)
  composer.onsubmit = async (event) => {
    event.preventDefault()
    if (chatPending || !prompt.value.trim()) return
    notice()
    const session = chatSession
    const content = prompt.value.trim()
    activeModel = picker.value
    const messages = chatMessages.slice(-22).map((message) => ({
      role: message.role,
      content: message.content.slice(0, 12000),
    }))
    messages.push({ role: 'user', content })
    chatMessages.push({ role: 'user', content })
    prompt.value = ''
    chatPending = true
    picker.disabled = send.disabled = clear.disabled = true
    showTranscript()
    try {
      const result = await api('model-chat', 'POST', { modelId: activeModel, messages })
      if (session === chatSession) chatMessages.push({ role: 'assistant', content: result.text })
    } catch (error) {
      if (session === chatSession) {
        chatMessages.pop()
        prompt.value = content
        notice(error.message)
      }
    } finally {
      if (session === chatSession) {
        chatPending = false
        picker.disabled = send.disabled = clear.disabled = false
        showTranscript()
        if (area === 'chat' && version !== renderVersion) await run(reload)()
      }
    }
  }
  picker.onchange = () => {
    activeModel = picker.value
  }
  box.append(transcript, composer)
  el('rows').append(box)
  showTranscript()
}
const reminderFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit',
})
function localReminder(value) {
  if (!value) return ''
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(value)) return value.replace(' ','T')
  if (!/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return ''
  const at = Date.parse(value)
  return Number.isFinite(at) ? reminderFormatter.format(at).replace(' ','T') : ''
}

async function openBusinessCustomer(id, signal) {
  const version = renderVersion
  const path = 'business/customers/' + encodeURIComponent(id)
  const {row:item, canUpdate} = await api(path,'GET',undefined,undefined,signal)
  if (version !== renderVersion || signal?.aborted) return
  const next = localReminder(item.nextReminder)
  const details = facts(item, [item.owner, item.stage, item.note, next ? next.replace('T',' ')+'（北京时间）' : item.nextReminder].filter(Boolean))
  const fields = canUpdate ? [
    field('stage','跟进阶段','select',{choices:options(stages),value:stages.includes(item.stage)?item.stage:stages[0]}),
    field('note','备注','textarea',{required:false,maxLength:500,value:item.note || ''}),
    field('nextReminder','下次跟进（北京时间）','datetime-local',{required:false,value:next}),
  ] : []
  form(item.company,fields,canUpdate ? input=>{
    if (item.nextReminder && !next && !input.nextReminder) delete input.nextReminder
    return api(path,'PATCH',input)
  } : undefined,{details})
}

async function renderDashboard(url, version) {
  const holder = el('trade-dashboard')
  const {mount,dashboardText,askCompanyAssistant} = await import(url)
  if (version !== renderVersion) return
  const initialMail = initialDashboardMail ? {id:initialDashboardMail,reply:query.get('reply')==='1'} : undefined
  initialDashboardMail = null
  disposeDashboard = mount(holder,dashboardText('zh-CN'),async (target, signal)=>{
    if (target.type === 'customer') return openBusinessCustomer(target.id,signal)
    if (target.type === 'customers') {
      area = 'customers'
      await reload()
    }
    if (target.type === 'acquisition') {
      area = 'runs'
      await reload()
    }
  },{
    companyMail:true,
    withKnowledge:true,
    initialMail,
    askAssistant:askCompanyAssistant,
    readSummary: async signal=>(await api('business/dashboard','GET',undefined,undefined,signal)).daily
  })
  if (!initialMail && initialDashboardCustomer) {
    const id = initialDashboardCustomer
    initialDashboardCustomer = null
    await openBusinessCustomer(id)
  }
}

async function renderBusiness(data, version) {
  const active = area
  el('title').textContent = areas[active]
  el('summary').textContent = '正在读取…'
  const { rows, canCreate } = await api('business/' + active)
  if (version !== renderVersion) return
  el('summary').textContent =
    active === 'runs'
      ? '按关键词搜索，或从公开官网采集。符合条件的结果会进入客户管理和公司管理。'
      : '显示最近的 ' + rows.length + ' 条记录'
  if (active === 'customers') {
    if (canCreate)
      action('添加客户', () =>
        form(
          '添加客户',
          [
            field('company', '公司名称', 'text', { maxLength: 200 }),
            field('country', '国家或地区', 'text', { required: false, maxLength: 80 }),
            field('email', '联系邮箱', 'email', { required: false, maxLength: 160 }),
          ],
          (input) => api('business/customers', 'POST', input),
        ),
      )
    for (const item of rows)
      row(
        item.company,
        detailText([item.website, item.email, item.country]),
        detailText([item.owner, item.stage]),
        [button('跟进', () => openBusinessCustomer(item.id))],
      )
  } else if (active === 'directory') {
    for (const item of rows)
      row(item.company, detailText([item.website, item.business]), item.owner, [
        button('查看资料', () => {
          const details = facts(item, [
            item.business,
            ...item.emails,
            ...item.phones,
            ...item.people.map((person) => detailText([person.name, person.title])),
          ])
          if (item.evidence.length) {
            details.append(node('h3', '公开来源'))
            for (const source of item.evidence)
              details.append(targetLink(source.url), node('p', source.text))
          }
          form(
            item.company,
            [
              field('notes', '公司备注', 'textarea', {
                maxLength: 2000,
                required: false,
                value: item.notes,
              }),
            ],
            (input) => api('business/directory/' + item.id, 'PATCH', input),
            { details },
          )
        }),
      ])
  } else {
    action('新建采集', () =>
      form(
        '新建采集',
        [
          field('mode', '采集方式', 'select', {
            choices: [
              { id: 'keyword', name: '关键词搜客' },
              { id: 'website', name: '指定公开官网' },
            ],
          }),
          field('target', '关键词或 HTTPS 官网地址', 'text', { minLength: 2, maxLength: 500 }),
        ],
        (input) => api('business/runs', 'POST', input),
        { label: '开始采集', busy: '正在采集…' },
      ),
    )
    for (const job of rows) {
      const result = job.result || {}
      const status =
        job.status === 'completed'
          ? '新增 ' +
            result.captured +
            ' · 已在公司库 ' +
            result.duplicates +
            ' · 无法核实 ' +
            result.failures
          : job.status === 'running'
            ? '进行中'
            : result.message || '任务中断，请重试'
      row(
        job.target,
        detailText([
          job.owner,
          job.mode === 'keyword' ? '关键词搜客' : '公开官网采集',
          new Date(job.createdAt).toLocaleString('zh-CN'),
        ]),
        status,
        [],
      )
    }
  }
  if (!rows.length)
    el('rows').append(node('div', active === 'runs' ? '暂无采集任务' : '暂无记录', 'empty'))
}
async function reload() {
  disposeDashboard?.()
  disposeDashboard = undefined
  const version = ++renderVersion
  const data = await api('overview' + (selected ? '?company=' + encodeURIComponent(selected) : ''))
  if (version !== renderVersion) return
  if (entry === 'management' && data.actor.role !== 'admin' && data.actor.role !== 'super_admin') {
    notice('当前账号没有管理后台权限。')
    return
  }
  login.hidden = true
  content.hidden = false
  document.documentElement.classList.toggle('embedded-management', embeddedManagement)
  document.documentElement.lang = 'zh-CN'
  el('logout').hidden = false
  el('user').textContent = data.actor.name
  el('primary').hidden = true
  el('back').hidden = !selected
  el('rows').replaceChildren()
  navigation(data)
  el('rows').classList.toggle('company-list', embeddedManagement && Boolean(data.tenants))
  const inDashboard = area === 'dashboard' && Boolean(data.dashboard)
  const inOperations = area === 'operations' && Boolean(data.operations)
  const inKnowledge = !data.apiClient && area === 'knowledge' && Boolean(data.workspaceName)
  const inPanel = inDashboard || inKnowledge || inOperations
  el('trade-dashboard').closest('main').classList.toggle('operations-workspace', inOperations)
  el('title').parentElement.hidden = inPanel
  el('summary').hidden = inPanel
  el('rows').hidden = inPanel
  el('trade-dashboard').hidden = !inPanel
  if (inKnowledge) {
    const { mountKnowledge } = await import('./knowledge.js')
    if (version !== renderVersion) return
    disposeDashboard = mountKnowledge(el('trade-dashboard'))
    return
  }
  if (inDashboard) return renderDashboard(data.dashboard,version)
  if (inOperations) {
    const { mountOperations } = await import(data.operations)
    if (version !== renderVersion) return
    disposeDashboard = mountOperations(el('trade-dashboard'), {
      enterprise: true,
      withKnowledge: !data.apiClient,
      open: (panel) => {
        if (panel === 'business' && !data.dashboard) throw new Error('业务看板未启用')
        area = panel === 'business' ? 'dashboard' : 'knowledge'
        return reload()
      },
    })
    return
  }
  if (area === 'account') {
    await renderAccount(version)
    if (data.actor.role === 'super_admin' && version === renderVersion)
      await renderArkKeys(version, data.actor)
    return
  }
  if ((area === 'ark' || area === 'companyArk') && data.company)
    return renderArkKeys(version, data.actor, data.company)
  if (data.actor.role === 'super_admin' && area === 'staff') return renderStaff(data, version)
  if (data.workspaceName && area === 'models') return renderModels(version)
  if (data.workspaceName && area === 'chat') return renderChat(version)
  if (data.workspaceName && area !== 'members') return renderBusiness(data, version)
  if (data.company && platformModels && data.actor.role === 'super_admin')
    return renderModels(version, data.company)
  if (data.tenants) {
    el('title').textContent = '公司管理'
    el('summary').textContent =
      data.tenants.length +
      ' 家公司 · ' +
      data.tenants.reduce((n, t) => n + t.activeMemberCount, 0) +
      ' 人已启用'
    action('开通公司', createCompany)
    for (const t of data.tenants)
      row(
        t.name,
        t.code + ' · 共 ' + t.memberCount + ' 人',
        t.activeMemberCount + ' / ' + t.seatLimit + ' 人已启用',
        [
          button('成员管理', async () => {
            selected = t.id
            platformModels = false
            await reload()
          }),
          button('配置模型', async () => {
            if (window.parent !== window) return openModels(t.id)
            selected = t.id
            platformModels = true
            await reload()
          }),
          button('火山技能密钥', async () => {
            selected = t.id
            platformModels = false
            area = 'companyArk'
            await reload()
          }),
          button('调整名额', () =>
            form('调整人数上限 · ' + t.name, [seatField(t.seatLimit)], (d) =>
              api('companies/' + t.id + '/seats', 'PATCH', { seatLimit: Number(d.seatLimit) }),
            ),
          ),
        ],
      )
  } else if (data.company) {
    const t = data.company,
      used = data.metrics.activeMemberCount,
      path = 'companies/' + t.id
    el('title').textContent = t.name
    el('summary').textContent =
      '共 ' +
      data.metrics.memberCount +
      ' 人 · 已启用 ' +
      used +
      ' 人 · 上限 ' +
      t.seatLimit +
      ' 人 · 剩余 ' +
      (t.seatLimit - used) +
      ' 个名额'
    if (
      !data.members.some(
        (m) =>
          m.status === 'active' && ['admin', 'company_admin', 'legacy_admin'].includes(m.roleCode),
      ) &&
      data.actor.role === 'super_admin'
    ) {
      action('创建公司管理员', () =>
        createMemberForm('创建公司管理员', identity, path + '/admin', true),
      )
    } else {
      const choices = data.roles
        .filter((r) => ['company_admin', 'sales_manager', 'sales_rep'].includes(r.code))
        .sort((a, b) => Number(b.code === 'sales_rep') - Number(a.code === 'sales_rep'))
      action('添加员工', () =>
        createMemberForm(
          '添加员工',
          [...identity, field('roleId', '角色', 'select', { choices })],
          path + '/members',
          data.canResetPasswords,
        ),
      )
    }
    for (const m of data.members) {
      row(
        m.name,
        m.email,
        (m.roleName || '员工') + ' · ' + (m.status === 'active' ? '启用' : '停用'),
        memberActions(m, path, data.canResetPasswords, data.actor),
      )
    }
  } else {
    el('title').textContent = '我的账号'
    el('summary').textContent = '已登录 · 员工账号'
    return
  }
  if (!el('rows').childElementCount)
    el('rows').append(node('div', data.tenants ? '暂无公司' : '暂无员工', 'empty'))
}
el('togglePassword').onclick = () => showPassword(el('signin-password').type === 'password')
el('signin').onsubmit = async (e) => {
  e.preventDefault()
  const f = e.target,
    b = f.querySelector('button[type="submit"]')
  if (b.disabled) return
  setSigningIn(true)
  try {
    notice()
    const credentials = Object.fromEntries(new FormData(f))
    if (atLogin && query.get('workspace') === 'owner') credentials.workspace = 'owner'
    const { redirectTo } = await api('login', 'POST', credentials)
    f.reset()
    publishTradeAccount()
    window.location.replace(redirectTo)
  } catch (error) {
    el('signinError').dataset.reason = error.message
    notice(signInError(error))
  } finally {
    setSigningIn(false)
  }
}
el('logout').onclick = run(async () => {
  await api('logout', 'POST', {})
  publishTradeAccount()
  notice()
  loggedOut()
  if (window.parent === window) window.location.replace(loginPage)
})
el('back').onclick = run(async () => {
  if (area === 'companyArk') area = 'companies'
  selected = ''
  platformModels = false
  await reload()
})
const unsubscribeAccount = subscribeTradeAccount(
  () => {
    if (atLogin) {
      window.location.reload()
      return
    }
    loggedOut()
    void reload().catch((error) => {
      if (login.hidden) notice(error.message)
    })
  },
  { local: false },
)
window.addEventListener('pagehide', unsubscribeAccount, { once: true })
if (atLogin) loggedOut()
else reload().catch((error) => {
  if (login.hidden) notice(error.message)
})
