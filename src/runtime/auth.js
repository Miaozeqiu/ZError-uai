const origin = 'https://uai.unipus.cn'
const entry = `${origin}/portal/sso/login`
const loginPath = /^https:\/\/uai\.unipus\.cn\/portal\/sso\/login\/?(?:[?#]|$)/
const fields = {
  account: 'input#username[type="text"]:not([readonly])',
  password: 'input#password[type="password"]:not([readonly])',
  remember: 'input#remember[type="checkbox"]',
  agreement: 'input#agreement[type="checkbox"]',
  submit: 'button.usso-login-btn',
}
const avatar = 'div[class*="UserPanel_userPanel__"] div[class*="UserPanel_avatar__"]'
const accountMenu = 'div[class*="UserPanel_userPanel__"] div[class*="UserPanel_triggerArea__"]'
const logoutItem = '[class*="UserPanel_userDropdownOverlay__"] [role="menuitem"][class*="UserPanel_logoutItem__"]'
const loginEntry = 'header[class*="u5-navbar_navbar__"] :is(button, a, [role="button"])'
const dialogs = '[role="dialog"], [role="alertdialog"]'
const loginLabel = /^(?:登\s*[录錄]|log\s*in|sign\s*in)$/i
const logoutLabel = /^(?:退出登[录錄]|log\s*out|sign\s*out)$/i
const logoutConfirmation = /(?:确定|确认)\s*(?:要\s*)?退出登[录錄]|are you sure.{0,50}(?:log|sign)\s*out/i
const verification = '.geetest_panel_show, .geetest_box_show, .usso-captcha-modal, .usso-img-captcha'
const notices = '[role="alert"], [class*="-message-warning"], [class*="-message-error"]'
const credentialError = /(?:账号|帐号|账户|用户名|密码).{0,20}(?:错误|有误|不正确|不匹配|不一致|不存在)|(?:incorrect|invalid|wrong).{0,30}(?:password|account|username)/i
const sameDocument = (a, b) => a && b && a.url === b.url && a.frameId === b.frameId && a.loaderId === b.loaderId
const result = (status, message) => ({ status, message, loggedIn: status === 'logged_in' })

function* call(op, args = {}) {
  const receipt = yield { op, args }
  if (!receipt || receipt.ok === false || receipt.denied || receipt.error) {
    const error = new Error('U校园账号操作未完成，请核对网页后继续。')
    error.reason = receipt?.reason || receipt?.error
    throw error
  }
  return receipt
}

function* observe() {
  const { documents = [] } = yield* call('document.list')
  const document = documents[0]
  if (!document?.url?.startsWith(`${origin}/`)) return { kind: 'outside' }
  if (!loginPath.test(document.url)) {
    const { nodes = [] } = yield* call('document.query', { document, selector: avatar, limit: 4 })
    return { kind: nodes.some(node => node.visible) ? 'signed_in' : 'portal', document }
  }
  const selectors = [...Object.values(fields), verification, notices].join(', ')
  const { nodes = [] } = yield* call('document.query', { document, selector: selectors, limit: 24 })
  const visible = nodes.filter(node => node.visible)
  const unique = predicate => {
    const matched = visible.filter(node => node.selector && predicate(node))
    return matched.length === 1 ? matched[0] : undefined
  }
  const byId = id => unique(node => node.attributes?.id === id)
  const challenge = visible.some(node => /\b(?:geetest_(?:panel|box)_show|usso-captcha-modal|usso-img-captcha)\b/.test(node.attributes?.class || ''))
  const messages = visible.filter(node => node.attributes?.role === 'alert' || /-message-(?:warning|error)\b/.test(node.attributes?.class || '')).map(node => node.text || '').filter(Boolean)
  return {
    kind: challenge ? 'verification' : 'login', document, messages,
    account: byId('username'), password: byId('password'), remember: byId('remember'), agreement: byId('agreement'),
    submit: unique(node => /\busso-login-btn\b/.test(node.attributes?.class || '')),
  }
}

function* readState(read = observe) {
  try { return yield* read() }
  catch (error) {
    if (error.reason !== 'document_changed') throw error
    yield* call('browser.wait', { ms: 250 })
    return yield* read()
  }
}

const ready = state => [state.account, state.password, state.remember, state.agreement, state.submit].every(node => node && !node.disabled)
const changed = () => result('page_changed', '登录页已变化，请核对当前网页后重新调用。')
const signedIn = () => result('logged_in', '已在 U校园 AI 版页面核对登录后的用户头像。')
const verify = () => result('verification_required', '请在网页完成 U校园要求的验证码或身份核验，再调用登录工具核对。')
const terms = () => result('terms_required', '登录页的协议尚未勾选，本次调用已关闭自动勾选。')

function* click(document, node) {
  yield* call('document.click', { document, selector: node.selector })
}

export function* loginFlow(args) {
  const acceptTerms = args.accept_terms !== false
  let state = yield* readState()
  if (state.kind === 'signed_in') return signedIn()
  if (state.kind === 'outside') return changed()
  if (state.kind === 'portal') yield* call('document.navigate', { document: state.document, url: entry })
  for (let attempt = 0; attempt < 12 && !ready(state) && state.kind !== 'verification' && state.kind !== 'signed_in'; attempt++) {
    yield* call('browser.wait', { ms: 400 })
    state = yield* readState()
    if (state.kind === 'outside') return changed()
  }
  if (state.kind === 'signed_in') return signedIn()
  if (state.kind === 'verification') return verify()
  if (!ready(state)) return result('form_unavailable', '当前密码登录表单未就绪。请在网页切换到密码登录，然后重试。')
  if (!state.agreement.checked && !acceptTerms) return terms()

  const { document } = state
  const grant = yield { op: 'credentials.request', args: { document, replaceRejected: args.replace_credentials === true || state.messages.some(message => credentialError.test(message)) } }
  if (!grant?.ok || !grant.credential_id) return result('credentials_required', '请通过 ZError 的网站登录安全卡填写账号和密码。')
  state = yield* readState()
  if (!sameDocument(state.document, document) || !ready(state)) return changed()
  if (state.kind === 'verification') return verify()
  if (!state.agreement.checked && !acceptTerms) return terms()
  for (const field of ['account', 'password']) {
    yield* call('credentials.fill', { document, selector: fields[field], credential_id: grant.credential_id, field })
  }
  if (state.remember.checked) yield* click(document, state.remember)
  if (!state.agreement.checked) yield* click(document, state.agreement)

  const filled = yield* readState()
  if (!sameDocument(filled.document, document) || !ready(filled)) return changed()
  if (filled.kind === 'verification') return verify()
  if (!filled.account.hasValue || !filled.password.hasValue || filled.remember.checked || !filled.agreement.checked) {
    return result('form_unavailable', '安全填写或登录选项尚未生效，请在网页核对。')
  }
  yield* click(document, filled.submit)

  for (let attempt = 0; attempt < 18; attempt++) {
    yield* call('browser.wait', { ms: 350 })
    const next = yield* readState()
    if (next.kind === 'signed_in') return signedIn()
    if (next.kind === 'outside') return changed()
    if (next.kind === 'verification') return verify()
    if (next.messages?.some(message => credentialError.test(message))) {
      return result('credentials_rejected', '网站拒绝了账号或密码。请使用 replace_credentials=true 重新打开安全卡。')
    }
    if (next.messages?.length && !next.submit?.disabled) return result('login_rejected', '网站显示登录提示，请在网页核对后继续。')
  }
  return result('pending', '已提交，暂未看到登录后的用户头像。请核对网页状态。')
}

const logoutResult = (status, message) => ({
  status, message, loggedOut: status === 'logged_out' || status === 'already_logged_out',
})
const logoutPageChanged = () => logoutResult('page_changed', '当前网页已变化，请核对后再退出登录。')

function uniqueControl(nodes, matches) {
  const controls = nodes.filter(node => node.visible && node.selector && !node.disabled && matches(node))
  return controls.length === 1 ? controls[0] : undefined
}

function* observeLogout() {
  const { documents = [] } = yield* call('document.list')
  const document = documents[0]
  if (!document?.url?.startsWith(`${origin}/`)) return {}
  if (loginPath.test(document.url)) {
    const { nodes = [] } = yield* call('document.query', { document, selector: `${fields.account}, ${fields.password}`, limit: 4 })
    const hasField = id => nodes.some(node => node.visible && node.attributes?.id === id)
    return { document, loggedOut: hasField('username') && hasField('password') }
  }
  const selector = [avatar, accountMenu, logoutItem, loginEntry, dialogs].join(', ')
  const { nodes = [] } = yield* call('document.query', { document, selector, limit: 32 })
  const hasAvatar = nodes.some(node => node.visible && node.attributes?.class?.includes('UserPanel_avatar__'))
  const hasLoginEntry = nodes.some(node => node.visible
    && (['a', 'button'].includes(String(node.tag).toLowerCase()) || node.attributes?.role === 'button')
    && loginLabel.test((node.text || '').trim()))
  return {
    document,
    loggedOut: !hasAvatar && hasLoginEntry,
    hasAvatar,
    menu: uniqueControl(nodes, node => node.attributes?.class?.includes('UserPanel_triggerArea__')),
    item: uniqueControl(nodes, node => node.attributes?.class?.includes('UserPanel_logoutItem__') && logoutLabel.test((node.text || '').trim())),
    dialog: uniqueControl(nodes, node => ['dialog', 'alertdialog'].includes(node.attributes?.role) && logoutConfirmation.test(node.text || '')),
  }
}

export function* logoutFlow(args) {
  let state = yield* readState(observeLogout)
  if (!state.document) return logoutPageChanged()
  if (state.loggedOut) return logoutResult('already_logged_out', 'U校园 AI 版当前未登录。')
  if (args.verify_only === true) {
    return state.hasAvatar
      ? logoutResult('still_logged_in', '页面仍显示账户头像。')
      : logoutResult('pending', '暂未核对到登录入口或账户头像，请重新读取官网页面。')
  }
  const { document } = state

  if (state.hasAvatar && !state.item && state.menu) {
    yield* click(document, state.menu)
    for (let attempt = 0; attempt < 10 && !state.item; attempt++) {
      yield* call('browser.wait', { ms: 250 })
      state = yield* readState(observeLogout)
      if (state.loggedOut) return logoutResult('already_logged_out', 'U校园 AI 版当前未登录。')
      if (!sameDocument(state.document, document)) return logoutPageChanged()
    }
  }
  if (!state.hasAvatar || !state.item) return logoutResult('menu_unavailable', '当前网页未找到可用的「退出登录」菜单项。')
  yield* click(document, state.item)

  let confirmed = false
  for (let attempt = 0; attempt < 18; attempt++) {
    yield* call('browser.wait', { ms: 350 })
    state = yield* readState(observeLogout)
    if (!state.document) return logoutPageChanged()
    if (state.loggedOut) return logoutResult('logged_out', '已退出 U校园 AI 版，并核对了页面的登录入口。')
    if (state.dialog && !confirmed && sameDocument(state.document, document)) {
      const { nodes = [] } = yield* call('document.query', { document, selector: `${state.dialog.selector} button.ant-btn-primary`, limit: 4 })
      const confirm = uniqueControl(nodes, node => /^(?:确\s*定|确\s*认|退出登[录錄]|yes|ok|confirm|log\s*out|sign\s*out)$/i.test((node.text || '').trim()))
      if (confirm) {
        yield* click(document, confirm)
        confirmed = true
      }
    }
  }
  return logoutResult('pending', '已点击退出登录，暂未核对到未登录状态。请查看当前网页。')
}
