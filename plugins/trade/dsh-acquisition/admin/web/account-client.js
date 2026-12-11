const api = '/trade-admin/api/'
const channelName = 'dsh-trade-account'
const changed = 'session-changed'
let channel
let subscriptions = 0

export function subscribeTradeAccount(callback, { local = true } = {}) {
  channel ??= new BroadcastChannel(channelName)
  subscriptions++
  const receive = (event) => {
    if (event.data === changed) callback()
  }
  channel.addEventListener('message', receive)
  if (local) window.addEventListener(changed, callback)
  return () => {
    channel.removeEventListener('message', receive)
    if (--subscriptions === 0) {
      channel.close()
      channel = undefined
    }
    if (local) window.removeEventListener(changed, callback)
  }
}

export function publishTradeAccount() {
  const sender = channel || new BroadcastChannel(channelName)
  sender.postMessage(changed)
  if (sender !== channel) sender.close()
  window.dispatchEvent(new Event(changed))
}

export async function requestTradeAccount(path, { method = 'GET', body, signal, owner } = {}) {
  const response = await fetch(api + path, {
    method,
    signal,
    headers: {
      ...(body && { 'content-type': 'application/json', 'x-trade-request': '1' }),
      ...(owner && { 'x-trade-model-owner': owner }),
    },
    body: body && JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.message), { status: response.status })
  return result
}
