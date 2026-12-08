const byId = (id) => document.getElementById(id)
const language = byId('login-language')
const menu = document.querySelector('.login-menu-button')
const nav = byId('login-navigation')
const entries = []
for (const [selector, attribute] of [['data-en', null], ['data-en-label', 'aria-label'], ['data-en-placeholder', 'placeholder']]) {
  for (const element of document.querySelectorAll('[' + selector + ']')) {
    entries.push({ element, attribute, zh: attribute ? element.getAttribute(attribute) : element.textContent, en: element.getAttribute(selector) })
  }
}
const copy = (zh, en) => language.value === 'en' ? en : zh

/** Update the sign-in button while its request is pending. */
export function setSigningIn(busy) {
  const button = document.querySelector('#signin button[type="submit"]')
  button.disabled = busy
  button.firstElementChild.textContent = busy ? copy('正在登录…', 'Signing in…') : copy('登录', 'Sign in')
}

/** Keep the password control, its icon and its accessible name in sync. */
export function showPassword(visible) {
  const button = byId('togglePassword')
  byId('signin-password').type = visible ? 'text' : 'password'
  button.querySelector('span').textContent = visible ? copy('隐藏', 'Hide') : copy('显示', 'Show')
  button.setAttribute('aria-label', visible ? copy('隐藏密码', 'Hide password') : copy('显示密码', 'Show password'))
  button.querySelector('use').setAttribute('href', '/trade-admin/sign-in-icons.svg#' + (visible ? 'eye-slash' : 'eye'))
}

/** Apply the selected language to the public sign-in page. */
export function displaySignIn() {
  document.documentElement.lang = language.value
  document.title = copy('账号登录 · 天成教育', 'Sign in · Tiancheng Education')
  for (const { element, attribute, zh, en } of entries) {
    if (attribute) element.setAttribute(attribute, copy(zh, en))
    else element.textContent = copy(zh, en)
  }
  showPassword(byId('signin-password').type === 'text')
  setSigningIn(document.querySelector('#signin button[type="submit"]').disabled)
}

const accountErrors = {
  '账号或密码错误，或账号已停用': 'Incorrect account or password, or the account has been disabled.',
  '登录请求过多，请稍后再试': 'Too many sign-in attempts. Please try again later.',
  '后台暂时无法完成请求': 'Sign-in is temporarily unavailable. Please try again.',
}

/** Present a server sign-in failure in the selected language. */
export function signInError(error) {
  return copy(error.message, accountErrors[error.message] || 'Unable to sign in. Please try again.')
}

language.addEventListener('change', () => {
  displaySignIn()
  const message = byId('signinError')
  if (!message.hidden && message.dataset.reason) message.textContent = signInError({ message: message.dataset.reason })
})
menu.addEventListener('click', () => menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') !== 'true')))
document.addEventListener('click', (event) => {
  if (!menu.contains(event.target) && !nav.contains(event.target) || event.target.closest('.login-nav a'))
    menu.setAttribute('aria-expanded', 'false')
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
    menu.setAttribute('aria-expanded', 'false')
    menu.focus()
  }
})
