import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import Ajv from 'ajv'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import variant from '@jitl/quickjs-wasmfile-release-sync'

const artifact = JSON.parse(await readFile(new URL('../dist/runtime.json', import.meta.url), 'utf8'))
const quickjs = await newQuickJSWASMModuleFromVariant(variant)
const ajv = new Ajv({ allErrors: true, strict: false })
const doc = { frameId: 'frame', loaderId: 'loader', url: 'https://uai.unipus.cn/' }

async function execute({ args = {}, documents = [doc], query = () => ({ ok: true, nodes: [], total: 0, truncated: false }), tool = 'inspect', host } = {}) {
  const spec = artifact.tools.find(item => item.name === tool) || artifact.tools[0]
  assert(ajv.validate(spec.parameters, args), JSON.stringify(ajv.errors))
  const runtime = quickjs.newRuntime(), context = runtime.newContext(), calls = []
  runtime.setMemoryLimit(8 * 1024 * 1024)
  let deadline = 0
  runtime.setInterruptHandler(() => performance.now() > deadline)
  const evaluate = code => {
    deadline = performance.now() + 500
    const result = context.evalCode(code)
    if (result.error) {
      const error = context.dump(result.error)
      result.error.dispose()
      throw new Error(error.message || JSON.stringify(error))
    }
    try { return JSON.parse(context.getString(result.value)) } finally { result.value.dispose() }
  }
  try {
    evaluate(artifact.bundle.code + ';const task=ZErrorSitePackage.create(' + JSON.stringify({ tool, args }) + ');JSON.stringify(true)')
    let receipt = null
    for (let index = 0; index < 96; index++) {
      const step = evaluate('JSON.stringify(task.next(' + JSON.stringify(receipt) + '))')
      if (step.done) {
        assert(ajv.validate(spec.result, step.value), JSON.stringify(ajv.errors))
        return { result: step.value, calls }
      }
      assert(spec.commands.includes(step.value.op), '命令必须在编译产物中声明')
      calls.push(step.value)
      receipt = host ? await host(step.value) : step.value.op === 'document.list' ? { ok: true, documents } : await query(step.value.args)
    }
    assert.fail('命令数超限')
  } finally { context.dispose(); runtime.dispose() }
}

test('编译产物具有完整哈希、受限命令与可校验 schema', () => {
  assert.equal(artifact.apiVersion, 2)
  assert.equal(artifact.bundle.sha256, createHash('sha256').update(artifact.bundle.code).digest('hex'))
  assert(Buffer.byteLength(artifact.bundle.code) < 256 * 1024)
  assert.deepEqual(artifact.tools[0].commands, ['document.list', 'document.query'])
  assert(!ajv.validate(artifact.tools[0].parameters, { limit: 25 }))
  assert(!ajv.validate(artifact.tools[0].parameters, { password: 'must-not-accept' }))
})

test('QuickJS 读取有界页面，不返回输入值或猜测登录完成', async () => {
  const { result, calls } = await execute({ args: { limit: 2, offset: 3 }, query: args => {
    assert.deepEqual(args.document, doc)
    assert.equal(args.limit, 2); assert.equal(args.offset, 3)
    assert(!/input|textarea/.test(args.selector))
    return { ok: true, nodes: [
      { tag: 'h1', text: ' U校园   AI 版 ', visible: true, selector: 'h1', value: 'private-fixture' },
      { tag: 'button', text: '登录', visible: true, selector: 'button' },
    ], total: 8, truncated: true }
  } })
  assert.equal(result.status, 'observed')
  assert.equal(result.pages[0].items[0].text, 'U校园 AI 版')
  assert.equal(result.pages[0].truncated, true)
  assert.equal(calls.length, 2)
  assert(!JSON.stringify(result).includes('private-fixture'))
  assert(!Object.hasOwn(result, 'loggedIn'))
})

test('非授权域文档不触发 DOM 读取', async () => {
  for (const url of ['https://u.unipus.cn/', 'https://uai.unipus.cn.evil.example/', 'http://uai.unipus.cn/', 'https://uai.unipus.cn:8443/']) {
    await assert.rejects(execute({ documents: [{ ...doc, url }], query: () => assert.fail('不应读取其他域') }), /没有.*授权页面/)
  }
})

test('最多读取四个授权文档，隐藏节点不会成为操作建议', async () => {
  const { result, calls } = await execute({ documents: Array.from({ length: 7 }, (_, index) => ({ ...doc, frameId: String(index) })), query: () => ({
    ok: true, nodes: [{ tag: 'button', text: '隐藏提交', visible: false, selector: 'button' }], total: 1, truncated: false,
  }) })
  assert.equal(result.pages.length, 4)
  assert.equal(calls.length, 5)
  assert(result.pages.every(page => !page.items.length))
})

test('宿主拒绝读取时立即失败，不把错误当作空页面成功', async () => {
  await assert.rejects(execute({ query: () => ({ ok: false, denied: true }) }), /读取.*失败/)
})

test('未发布的工具不能绕过命令声明执行', async () => {
  await assert.rejects(execute({ tool: 'unpublished' }), /未知.*工具/)
})

function loginPage({ outcome = 'success', startsAtPortal = false } = {}) {
  const page = { ...doc, url: 'https://uai.unipus.cn/portal/sso/login' }
  const originPage = { ...doc, url: 'https://uai.unipus.cn/portal' }
  const input = (id, options = {}) => ({ selector: `#${id}`, attributes: { id }, visible: true, ...options })
  const account = input('username'), password = input('password')
  const remember = input('remember', { checked: true }), agreement = input('agreement', { checked: false })
  const submit = input('submit', { attributes: { class: 'usso-login-btn' } })
  let submitted = false, signedIn = false, atPortal = startsAtPortal
  return ({ op, args }) => {
    const current = signedIn ? originPage : atPortal ? doc : page
    if (args.document) assert.deepEqual(args.document, current)
    if (op === 'document.list') return { ok: true, documents: [current] }
    if (op === 'document.query') {
      if (signedIn || atPortal) {
        assert.match(args.selector, /UserPanel_avatar/)
        return { ok: true, nodes: signedIn ? [{ visible: true }] : [] }
      }
      const nodes = [account, password, remember, agreement, submit]
      if (submitted && outcome === 'captcha') nodes.push({ visible: true, attributes: { class: 'geetest_panel_show' } })
      if (submitted && outcome === 'rejected') nodes.push({ visible: true, attributes: { role: 'alert' }, text: '账号或密码错误' })
      return { ok: true, nodes }
    }
    if (op === 'credentials.request') return { ok: true, credential_id: 'test-grant' }
    if (op === 'document.navigate') {
      assert(atPortal)
      assert.equal(args.url, page.url)
      atPortal = false
    } else if (op === 'credentials.fill') {
      assert.equal(args.credential_id, 'test-grant')
      assert.match(args.selector, args.field === 'account' ? /^input#username/ : /^input#password/)
      assert.deepEqual(Object.keys(args).sort(), ['credential_id', 'document', 'field', 'selector'])
      const field = args.field === 'account' ? account : password
      field.hasValue = true
    } else if (op === 'document.click') {
      if (args.selector === remember.selector) remember.checked = false
      else if (args.selector === agreement.selector) agreement.checked = true
      else {
        assert.equal(args.selector, submit.selector)
        assert(account.hasValue && password.hasValue && agreement.checked && !remember.checked)
        assert(!submitted)
        submitted = true
        signedIn = outcome === 'success'
      }
    } else assert.equal(op, 'browser.wait')
    return { ok: true }
  }
}

test('关闭自动勾选且协议尚未勾选时停在表单', async () => {
  const { result, calls } = await execute({ tool: 'login', args: { accept_terms: false }, host: loginPage() })
  assert.equal(result.status, 'terms_required')
  assert.deepEqual(calls.map(call => call.op), ['document.list', 'document.query'])
})

test('登录从公开主页进入表单，默认勾选协议并核对账户头像', async () => {
  const { result, calls } = await execute({ tool: 'login', host: loginPage({ startsAtPortal: true }) })
  assert.equal(result.status, 'logged_in')
  assert.equal(result.loggedIn, true)
  assert.equal(calls.filter(call => call.op === 'document.navigate').length, 1)
  assert(calls.some(call => call.op === 'document.click' && call.args.selector === '#agreement'))
  assert.equal(calls.filter(call => call.op === 'credentials.fill').length, 2)
  assert(!JSON.stringify(result).includes('test-grant'))
})

test('验证码与凭据错误均停止，不重放提交', async () => {
  for (const [outcome, status] of [['captcha', 'verification_required'], ['rejected', 'credentials_rejected'], ['pending', 'pending']]) {
    const { result, calls } = await execute({ tool: 'login', args: { accept_terms: true, replace_credentials: true }, host: loginPage({ outcome }) })
    assert.equal(result.status, status)
    assert.equal(result.loggedIn, false)
    assert.equal(calls.filter(call => call.op === 'document.click' && call.args.selector === '#submit').length, 1)
    assert.equal(calls.find(call => call.op === 'credentials.request').args.replaceRejected, true)
  }
})

function logoutPage(outcome) {
  const page = { ...doc, url: 'https://uai.unipus.cn/portal' }
  const node = (selector, attributes, text = '', tag = 'div') => ({ selector, attributes, text, tag, visible: true })
  const avatar = node('#avatar', { class: 'UserPanel_avatar__fixture' })
  const menu = node('#account-menu', { class: 'UserPanel_triggerArea__fixture' })
  const item = node('#logout', { role: 'menuitem', class: 'UserPanel_logoutItem__fixture' }, '退出登录', 'li')
  const dialog = node('#confirm-logout', { role: 'dialog' }, '确定要退出登录吗？')
  const unrelatedDialog = node('#other-dialog', { role: 'dialog' }, '确定保存吗？')
  const confirm = node('#confirm', { class: 'ant-btn-primary' }, '确 定', 'button')
  const login = node('#login', {}, '登 录', 'button')
  let open = false, confirming = false, loggedOut = outcome === 'already'
  return ({ op, args }) => {
    if (args.document) assert.deepEqual(args.document, page)
    if (op === 'document.list') return { ok: true, documents: [page] }
    if (op === 'document.query') {
      if (args.selector.includes('ant-btn-primary')) {
        assert.equal(args.selector, '#confirm-logout button.ant-btn-primary')
        return { ok: true, nodes: [confirm] }
      }
      const nodes = loggedOut ? [login] : [avatar, menu]
      if (open) nodes.push(item)
      if (confirming) nodes.push(dialog, unrelatedDialog)
      return { ok: true, nodes }
    }
    if (op === 'document.click') {
      if (args.selector === menu.selector) open = true
      else if (args.selector === item.selector) {
        assert(open)
        open = false
        confirming = outcome === 'confirm'
        loggedOut = outcome === 'direct'
      } else {
        assert.equal(args.selector, confirm.selector)
        assert(confirming)
        confirming = false
        loggedOut = true
      }
    } else assert.equal(op, 'browser.wait')
    return { ok: true }
  }
}

test('退出登录点击账户菜单并核对登录入口，支持退出确认弹窗', async () => {
  for (const outcome of ['direct', 'confirm']) {
    const { result, calls } = await execute({ tool: 'logout', host: logoutPage(outcome) })
    assert.equal(result.status, 'logged_out')
    assert.equal(result.loggedOut, true)
    const clicks = calls.filter(call => call.op === 'document.click').map(call => call.args.selector)
    assert.deepEqual(clicks, outcome === 'confirm' ? ['#account-menu', '#logout', '#confirm'] : ['#account-menu', '#logout'])
  }
})

test('已退出时只核对页面，未核对成功时不重复点击退出', async () => {
  const already = await execute({ tool: 'logout', host: logoutPage('already') })
  assert.equal(already.result.status, 'already_logged_out')
  assert.equal(already.result.loggedOut, true)
  assert.deepEqual(already.calls.map(call => call.op), ['document.list', 'document.query'])
  const pending = await execute({ tool: 'logout', host: logoutPage('pending') })
  assert.equal(pending.result.status, 'pending')
  assert.equal(pending.result.loggedOut, false)
  assert.deepEqual(pending.calls.filter(call => call.op === 'document.click').map(call => call.args.selector), ['#account-menu', '#logout'])
})

test('只核验退出结果时，即使仍然登录也不打开菜单', async () => {
  const { result, calls } = await execute({ tool: 'logout', args: { verify_only: true }, host: logoutPage('direct') })
  assert.equal(result.status, 'still_logged_in')
  assert.equal(result.loggedOut, false)
  assert.deepEqual(calls.map(call => call.op), ['document.list', 'document.query'])
})
