window.__ModuleLoader__.load({
  id: 'dsh-trade-admin',
  factory(require) {
    const { createElement: h, useRef, useState, useEffect } = require('react')
    const {
      Button,
      Input,
      Modal,
      Menu,
      Toast,
      IconUsersOutlineRegular,
      IconUsersOutlineMedium,
      IconUserOutlineRegular,
      IconSettingsOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const id = 'trade-admin'
    const api = () => import('/trade-admin/account-client.js')
    const openLogin = () => window.location.replace('/trade-admin/login?workspace=owner')
    const copy = {
      zh: {
        title: '管理后台',
        menu: '公司账号菜单',
        signIn: '公司账号登录',
        signOut: '退出登录',
        settings: '设置',
        accountSettings: '账号设置',
        models: '配置模型',
        modelLabels: {
          intro: '新会话优先使用公司默认模型。你也可以添加自己的 OpenAI 兼容提供商。',
          signedOut: '请从左下角登录公司账号来配置模型。',
          administrator: '在「我的模型」中配置平台账号自己使用的模型。选择公司可以给员工配置共享模型。',
          modelScope: '配置对象', myModels: '我的模型',
          addCompanyModel: '添加公司模型', setCompanyDefault: '设为公司默认',
          myDefault: '我的默认', setMyDefault: '设为我的默认',
          company: '公司提供', default: '公司默认', personal: '个人配置',
          enabled: '启用模型', disabled: '已停用',
        },
        modelsUnavailable: '无法启用公司和个人模型，请刷新工作台。',
        account: '登录账号',
        password: '密码',
        current: '当前密码',
        next: '新密码（至少 12 位，留空保留）',
        nextPlatform: '新密码（至少 6 位，留空保留）',
        close: '关闭',
        save: '保存',
        signingIn: '正在登录…',
        saving: '正在保存…',
        saved: '账号设置已保存',
        unavailable: '无法读取公司账号，请重试',
        retry: '重试',
        signInRequired: '请先登录公司账号。',
      },
      en: {
        title: 'Administration',
        menu: 'Company account menu',
        signIn: 'Sign in to company account',
        signOut: 'Sign out',
        settings: 'Settings',
        accountSettings: 'Account settings',
        models: 'Configure models',
        modelLabels: {
          intro: 'New conversations use the company default. You can also add your own OpenAI-compatible provider.',
          signedOut: 'Sign in to your company account from the sidebar to configure models.',
          administrator: 'Use My models for your platform account. Select a company to manage models shared with its employees.',
          modelScope: 'Model scope', myModels: 'My models',
          addCompanyModel: 'Add company model', setCompanyDefault: 'Set as company default',
          myDefault: 'My default', setMyDefault: 'Set as my default',
          company: 'Company model', default: 'Company default', personal: 'Personal model',
          enabled: 'Enable model', disabled: 'Disabled',
        },
        modelsUnavailable: 'Unable to enable company and personal models. Reload the workspace.',
        account: 'Sign-in name',
        password: 'Password',
        current: 'Current password',
        next: 'New password (at least 12 characters, optional)',
        nextPlatform: 'New password (at least 6 characters, optional)',
        close: 'Close',
        save: 'Save',
        signingIn: 'Signing in…',
        saving: 'Saving…',
        saved: 'Account settings saved',
        unavailable: 'Unable to load your company account. Please retry.',
        retry: 'Retry',
        signInRequired: 'Sign in to your company account first.',
      },
    }

    function useTradeAccount() {
      const [state, setState] = useState({ status: 'loading' })
      const refresh = useRef(null)
      useEffect(() => {
        let mounted = true
        let controller
        let unsubscribe
        api()
          .then((client) => {
            if (!mounted) return
            const read = () => {
              controller?.abort()
              const current = new AbortController()
              controller = current
              client
                .requestTradeAccount('account', { signal: current.signal })
                .then((account) => {
                  if (!current.signal.aborted) setState({ status: 'signedIn', account })
                })
                .catch((error) => {
                  if (!current.signal.aborted)
                    setState({ status: error.status === 401 ? 'signedOut' : 'failed' })
                })
            }
            refresh.current = read
            unsubscribe = client.subscribeTradeAccount(read)
            read()
          })
          .catch(() => {
            if (mounted) setState({ status: 'failed' })
          })
        return () => {
          mounted = false
          controller?.abort()
          unsubscribe?.()
          refresh.current = null
        }
      }, [])
      return [state, () => refresh.current?.()]
    }

    function TextField({ t, label, ...props }) {
      return h('label', { className: 'trade-account-field' }, t(label), h(Input, props))
    }

    function AccountForm({ t, account, onSuccess }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const active = useRef(null)
      useEffect(
        () => () => {
          active.current?.abort()
        },
        [],
      )
      const save = async (event) => {
        event.preventDefault()
        if (busy) return
        const form = event.currentTarget
        const data = Object.fromEntries(new FormData(form))
        const controller = new AbortController()
        active.current = controller
        setBusy(true)
        setError('')
        try {
          const client = await api()
          const body = account
            ? {
                currentPassword: data.currentPassword,
                ...(account.canChangeLogin ? { email: data.email } : {}),
                ...(data.newPassword ? { newPassword: data.newPassword } : {}),
              }
            : { email: data.email, password: data.password }
          await client.requestTradeAccount(account ? 'account' : 'login', {
            method: account ? 'PATCH' : 'POST',
            body,
            signal: controller.signal,
          })
          if (controller.signal.aborted) return
          form.reset()
          client.publishTradeAccount()
          onSuccess()
        } catch (failure) {
          if (!controller.signal.aborted) setError(failure.message || t('unavailable'))
        } finally {
          if (!controller.signal.aborted) setBusy(false)
        }
      }
      return h(
        'form',
        { onSubmit: save, className: 'trade-account-form', 'aria-busy': busy },
        h(TextField, {
          t,
          label: 'account',
          name: 'email',
          autoComplete: 'username',
          required: true,
          maxLength: 180,
          defaultValue: account?.login,
          readOnly: Boolean(account && !account.canChangeLogin),
          type: account?.canChangeLogin ? 'email' : 'text',
          'data-modal-autofocus': true,
          disabled: busy,
        }),
        account
          ? h(TextField, {
              t,
              label: 'current',
              name: 'currentPassword',
              type: 'password',
              required: true,
              autoComplete: 'current-password',
              maxLength: 128,
              disabled: busy,
            })
          : h(TextField, {
              t,
              label: 'password',
              name: 'password',
              type: 'password',
              required: true,
              autoComplete: 'current-password',
              maxLength: 128,
              disabled: busy,
            }),
        account &&
          h(TextField, {
            t,
            label: account.role === 'super_admin' ? 'nextPlatform' : 'next',
            name: 'newPassword',
            type: 'password',
            minLength: account.role === 'super_admin' ? 6 : 12,
            maxLength: 128,
            autoComplete: 'new-password',
            disabled: busy,
          }),
        error && h('div', { role: 'alert', className: 'trade-account-error' }, error),
        h(
          Button,
          { type: 'submit', variant: 'primary', disabled: busy },
          account ? t(busy ? 'saving' : 'save') : t(busy ? 'signingIn' : 'signIn'),
        ),
      )
    }

    function AccountSettings({ t }) {
      const [state, retry] = useTradeAccount()
      const [saved, setSaved] = useState(false)
      if (state.status === 'loading') return null
      if (state.status === 'failed')
        return h('div', null, t('unavailable'), h(Button, { onClick: retry }, t('retry')))
      return h(
        'section',
        { className: 'trade-account-settings' },
        state.status === 'signedOut' && h('p', null, t('signInRequired')),
        h(AccountForm, {
          key: state.account?.login || 'login',
          t,
          account: state.account,
          onSuccess: () => setSaved(Boolean(state.account)),
        }),
        saved && h(Toast, { text: t('saved'), onDone: () => setSaved(false) }),
      )
    }

    function AccountMenu({ t, wide, openSettings, settingsShortcut, platformOnly, renderFactorySlot }) {
      const [state, retry] = useTradeAccount()
      const [open, setOpen] = useState(false)
      const [dialog, setDialog] = useState('')
      const [notice, setNotice] = useState('')
      const [pending, setPending] = useState(false)
      const trigger = useRef(null)
      const signedIn = state.status === 'signedIn'
      const account = state.account
      useEffect(() => {
        if (!account || account.apiClient || platformOnly) return
        const controller = new AbortController()
        api()
          .then((client) =>
            client.requestTradeAccount('native-models/activate', {
              method: 'POST',
              body: {},
              signal: controller.signal,
            }),
          )
          .catch((error) => {
            if (!controller.signal.aborted && error.status !== 401 && error.status !== 403)
              setNotice(t('modelsUnavailable'))
          })
        return () => controller.abort()
      }, [account, platformOnly, t])
      if (platformOnly && (account?.role !== 'super_admin' || !account.apiClient)) return null
      const signOut = async () => {
        setPending(true)
        try {
          const client = await api()
          await client.requestTradeAccount('logout', { method: 'POST', body: {} })
          client.publishTradeAccount()
          openLogin()
        } catch (error) {
          if (error.status === 401) openLogin()
          else setNotice(error.message || t('unavailable'))
        } finally {
          setPending(false)
        }
      }
      const items = [
        {
          id: platformOnly ? 'models' : 'settings',
          label: t(platformOnly ? 'models' : 'settings'),
          icon: h(IconSettingsOutlineRegular, { size: 14 }),
          shortcut: settingsShortcut,
        },
        signedIn
          ? {
              id: 'account',
              label: t('accountSettings'),
              icon: h(IconUserOutlineRegular, { size: 14 }),
            }
          : { id: 'login', label: t('signIn'), icon: h(IconUserOutlineRegular, { size: 14 }) },
      ]
      if (signedIn)
        items.push({
          id: 'logout',
          label: t('signOut'),
          disabled: pending,
          icon: h('span', { className: 'trade-account-menu-inset', 'aria-hidden': true }),
        })
      return h(
        'div',
        { className: 'trade-account-launcher' },
        h(Menu, {
          open,
          side: 'top',
          portal: true,
          autoFocus: true,
          className: 'trade-account-anchor',
          items,
          anchor: h(
            'button',
            {
              ref: trigger,
              type: 'button',
              className: 'trade-account-trigger',
              'data-collapsed': !wide,
              'aria-haspopup': 'menu',
              'aria-expanded': open,
              'aria-label': t('menu'),
              onClick: () => {
                retry()
                setOpen(!open)
              },
            },
            h(
              'span',
              { className: 'trade-account-avatar', 'aria-hidden': true },
              signedIn ? [...account.name][0] : h(IconUserOutlineRegular, { size: 14 }),
            ),
            wide &&
              h(
                'span',
                { className: 'trade-account-label' },
                signedIn ? account.name : t('signIn'),
              ),
          ),
          onClose: () => setOpen(false),
          onSelect: (item) => {
            setOpen(false)
            trigger.current?.focus()
            if (item === 'settings') openSettings()
            else if (item === 'logout') void signOut()
            else setDialog(item)
          },
        }),
        notice && h(Toast, { text: notice, onDone: () => setNotice('') }),
        dialog === 'models'
          ? h(ModelDialog, { t, renderFactorySlot, onClose: () => setDialog('') })
          : dialog &&
          h(
            Modal,
            {
              open: true,
              onClose: () => setDialog(''),
              closeLabel: t('close'),
              title: t(dialog === 'account' ? 'accountSettings' : 'signIn'),
            },
            h(AccountForm, {
              t,
              account: dialog === 'account' ? account : undefined,
              onSuccess: () => {
                setDialog('')
                if (dialog === 'account') setNotice(t('saved'))
              },
            }),
          ),
      )
    }

    function PlatformAccountMenu({ useRemoteAccess, ...props }) {
      const hostSettings = useRemoteAccess('settings/describe')
      return hostSettings ? null : h(AccountMenu, { ...props, platformOnly: true })
    }

    function icon({ active, size }) {
      return h(active ? IconUsersOutlineMedium : IconUsersOutlineRegular, { size })
    }
    function SidebarBrandMark({ size }) {
      return h('img', {
        className: 'trade-sidebar-brand-mark',
        src: '/trade-admin/tiancheng-logo.png',
        alt: '',
        width: size,
        height: size,
        draggable: false,
      })
    }

    function SidebarBrandName() {
      return h(
        'span',
        { className: 'company-brand-wordmark trade-sidebar-brand-name' },
        h('strong', { lang: 'zh-CN' }, '天成教育'),
        h('small', { lang: 'en' }, 'TIANCHENG EDUCATION'),
      )
    }

    function Workspace({ t, renderFactorySlot }) {
      const frame = useRef(null)
      const [modelScope, setModelScope] = useState(null)
      useEffect(() => {
        const receive = (event) => {
          if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return
          const { type, companyId } = event.data || {}
          if (type !== 'trade-admin:open-models') return
          if (companyId === undefined) setModelScope('')
          else if (typeof companyId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(companyId)) setModelScope(companyId)
        }
        window.addEventListener('message', receive)
        return () => window.removeEventListener('message', receive)
      }, [])
      const closeModels = () => setModelScope(null)
      return [h('iframe', {
        key: 'management',
        ref: frame,
        title: t('title'),
        src: '/trade-admin/panel?section=management',
        style: {
          width: '100%',
          height: '100%',
          flex: '1 1 auto',
          border: 0,
          minHeight: 0,
          display: 'block',
        },
      }), modelScope !== null && h(ModelDialog, {
        key: 'models', t, company: modelScope, renderFactorySlot, onClose: closeModels,
      })]
    }

    function ModelDialog({ t, company, renderFactorySlot, onClose }) {
      return h(Modal, {
        open: true, title: t('models'), closeLabel: t('close'), onClose,
        className: 'trade-model-dialog', contentClassName: 'trade-model-dialog-content', bodyClassName: 'trade-model-dialog-body',
      },
        renderFactorySlot('settings.models.managed', {
          initialAction: company ? 'company:' + company : undefined,
          presentation: 'dialog',
        }, { fallback: h('p', { role: 'alert' }, t('modelsUnavailable')) }),
      )
    }

    function modelSettings(t) {
      const path = (company) => company ? 'companies/' + encodeURIComponent(company) + '/models' : 'models'
      return {
        label: (key) => t('model.' + key),
        async read(signal, company) {
          const client = await api()
          try {
            const personal = await client.requestTradeAccount('models', { signal })
            if (!personal.platform) return { kind: 'ready', ...personal }
            const { actor, tenants } = await client.requestTradeAccount('overview', { signal })
            if (actor.role !== 'super_admin' || actor.id !== personal.owner) throw Error(t('unavailable'))
            const companies = tenants.map(({ id, name }) => ({ id, name }))
            const selected = companies.some((item) => item.id === company) ? company : ''
            const { rows } = selected ? await client.requestTradeAccount(path(selected), { signal }) : personal
            return { kind: 'administrator', owner: actor.id, companies, company: selected, rows }
          } catch (error) {
            if (error.status === 401) return { kind: 'signed-out' }
            throw error
          }
        },
        subscribe(listener) {
          let disposed = false
          let unsubscribe
          api().then((client) => {
            if (!disposed) unsubscribe = client.subscribeTradeAccount(listener)
          }).catch(() => { if (!disposed) listener() })
          return () => {
            disposed = true
            unsubscribe?.()
          }
        },
        async save({ owner, company }, id, draft) {
          await (await api()).requestTradeAccount(id ? path(company) + '/' + id : path(company), {
            method: id ? 'PATCH' : 'POST', body: draft, owner,
          })
        },
        async remove({ owner, company }, id) {
          await (await api()).requestTradeAccount(path(company) + '/' + id, { method: 'DELETE', body: {}, owner })
        },
        async setDefault({ owner, company }, modelId) {
          await (await api()).requestTradeAccount(path(company) + '/default', { method: 'PUT', body: { modelId }, owner })
        },
      }
    }

    function registerAdministrationEntry(ctx, t) {
      let disposed = false
      let subscription
      let registration
      let shownRole
      let controller
      const update = (role) => {
        if (shownRole === role) return
        registration?.()
        registration = undefined
        shownRole = role
        if (role !== 'admin' && role !== 'super_admin') return
        registration = ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id,
            order: 56,
            locale: id,
            label: () => t('title'),
          },
          icon,
        )
      }
      api()
        .then((client) => {
          if (disposed) return
          const refresh = () => {
            controller?.abort()
            const current = new AbortController()
            controller = current
            client
              .requestTradeAccount('account', { signal: current.signal })
              .then((account) => {
                if (!current.signal.aborted) update(account.role)
              })
              .catch((error) => {
                if (current.signal.aborted) return
                if (error.status === 401) openLogin()
                else update(undefined)
              })
          }
          const onVisible = () => { if (!document.hidden) refresh() }
          const onRestore = (event) => { if (event.persisted) window.location.reload() }
          const unsubscribe = client.subscribeTradeAccount(refresh)
          document.addEventListener('visibilitychange', onVisible)
          window.addEventListener('pageshow', onRestore)
          subscription = () => {
            unsubscribe()
            document.removeEventListener('visibilitychange', onVisible)
            window.removeEventListener('pageshow', onRestore)
          }
          refresh()
        })
        .catch(() => {
          if (!disposed) update(undefined)
        })
      return () => {
        disposed = true
        controller?.abort()
        subscription?.()
        registration?.()
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const dictionaries = Object.fromEntries(Object.entries(copy).map(([language, data]) => {
          const { modelLabels, ...entries } = data
          return [language, {
            ...entries,
            ...Object.fromEntries(Object.entries(modelLabels).map(([key, label]) => ['model.' + key, label])),
          }]
        }))
        ctx.effect(() => ctx.locale.register(id, dictionaries))
        ctx.effect(() => {
          const style = document.createElement('link')
          style.rel = 'stylesheet'
          style.href = '/trade-admin/account-launcher.css'
          document.head.append(style)
          return () => style.remove()
        })
        const t = ctx.locale.bind(id)
        ctx.provide('managedModelSettings', modelSettings(t))
        ctx.slots.inject('sidebar.brand.mark', () =>
          ctx.slots.register({ name: 'sidebar.brand.mark' }, SidebarBrandMark),
        )
        ctx.slots.inject('sidebar.brand.name', () =>
          ctx.slots.register({ name: 'sidebar.brand.name' }, SidebarBrandName),
        )
        ctx.slots.inject('settings.launcher', () =>
          ctx.slots.register(
            {
              name: 'settings.launcher',
              locale: id,
            },
            AccountMenu,
          ),
        )
        ctx.slots.inject('sidebar.footer.action', () =>
          ctx.slots.register({ name: 'sidebar.footer.action', id: 'trade-platform-account', locale: id }, PlatformAccountMenu),
        )
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'trade-account',
              order: -10,
              label: () => t('accountSettings'),
              locale: id,
            },
            AccountSettings,
          ),
        )
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: id, locale: id }, Workspace),
        )
        ctx.slots.inject('sidebar.panellist', () => registerAdministrationEntry(ctx, t))
      },
    }
  },
})
