import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import Ajv from 'ajv'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import variant from '@jitl/quickjs-wasmfile-release-sync'

const artifact = JSON.parse(await readFile(new URL('../dist/runtime.json', import.meta.url), 'utf8'))
const learnerArtifact = JSON.parse(await readFile(new URL('../dist/learning/runtime.json', import.meta.url), 'utf8'))
const quickjs = await newQuickJSWASMModuleFromVariant(variant)
const ajv = new Ajv({ allErrors: true, strict: false })
const doc = { frameId: 'frame', loaderId: 'loader', url: 'https://uai.unipus.cn/' }

async function execute({ args = {}, resume, documents = [doc], query = () => ({ ok: true, nodes: [], total: 0, truncated: false }), tool = 'inspect', host, packageFile = artifact } = {}) {
  const spec = packageFile.tools.find(item => item.name === tool) || packageFile.tools[0]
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
    evaluate(packageFile.bundle.code + ';const task=ZErrorSitePackage.create(' + JSON.stringify({ tool, args, resume }) + ');JSON.stringify(true)')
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

test('课程列表在运行包内整理任务数量，匹配唯一教程并核对详情页', async () => {
  const catalog = { ...doc, url: 'https://uai.unipus.cn/app/cmgt/course-management' }
  const detail = { ...doc, loaderId: 'tutorial', url: 'https://uai.unipus.cn/app/cmgt/resource-detail/20001' }
  const node = (index, selector, className, text) => ({ index, selector, attributes: { class: className }, text, visible: true })
  const cards = [node(1, '', 'course-card-stu', '听力通关 已学任务： 14/18'),
    { ...node(2, '', '', '听力通关'), tag: 'p', attributes: { title: '听力通关' } },
    node(3, '', 'course-card-stu', '阅读通关 已学任务： 0/23'),
    { ...node(4, '', '', '阅读通关'), tag: 'p', attributes: { title: '阅读通关' } }]
  let current = doc
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [current] }
    if (args.document) assert.deepEqual(args.document, current)
    if (op === 'document.navigate') { assert.equal(args.url, catalog.url); current = catalog }
    if (op === 'document.query') {
      if (current === detail) return { ok: true, nodes: [node(1, '#book', 'courses-info_nameLabel__test', '听力通关')] }
      if (args.selector.endsWith(' .link-to-course')) return { ok: true, nodes: [node(1, '#first-entry', 'link-to-course', '')] }
      return { ok: true, nodes: cards }
    }
    if (op === 'document.click') { assert.equal(args.selector, '#first-entry'); current = detail }
    return { ok: true }
  }
  const listed = await execute({ tool: 'courses', host })
  assert.deepEqual(listed.result.courses, [{ title: '听力通关', completed: 14, total: 18 }, { title: '阅读通关', completed: 0, total: 23 }])
  assert.equal(listed.calls.length, 4)
  const ambiguous = await execute({ tool: 'courses', args: { tutorial: '通关' }, host })
  assert.equal(ambiguous.result.status, 'ambiguous')
  assert(!ambiguous.calls.some(call => call.op === 'document.click'))
  const opened = await execute({ tool: 'courses', args: { tutorial: '听力通关' }, host })
  assert.equal(opened.result.status, 'opened')
  assert.equal(opened.result.url, detail.url)
})

test('目录仅返回可见任务并保留未知状态', async () => {
  const document = { ...doc, url: 'https://uai.unipus.cn/app/cmgt/resource-detail/20001' }
  const row = (index, selector, classes, text, visible = true) => ({ index, selector, attributes: { class: classes }, text, visible })
  const { result, calls } = await execute({ tool: 'course_outline', documents: [document], query: () => ({ ok: true, nodes: [
    row(1, '#book', 'courses-info_nameLabel__test', '听力通关'),
    row(2, '#unit-active', 'unipus-tabs_tabItemContainer__test unipus-tabs_tabActive__test', '第1章'),
    row(3, '#unit-visible', 'courses-unit_unitName__test', '听力篇章备考攻略'),
    row(4, '#lesson-14', 'ant-collapse-header', '课时14：听力篇章初始篇'),
    row(5, '#task-14', 'courses-unit_taskItemContainer__test', '听力篇章初始篇必修未开始'),
    row(6, '#task-14 > span', 'courses-unit_nodeCompleteState__test', ''),
    row(7, '#lesson-15', 'ant-collapse-header', '课时15：听力篇章解题篇'),
    row(8, '#task-15', 'courses-unit_taskItemContainer__test', '听力篇章解题篇必修'),
    row(9, '#hidden', 'courses-unit_taskItemContainer__test', '隐藏课时 已完成', false),
  ] }) })
  assert.deepEqual(result.chapters, [{ number: 1, name: '听力篇章备考攻略', active: true }])
  assert.deepEqual(result.tasks, [
    { title: '课时14：听力篇章初始篇', required: true, status: '未开始' },
    { title: '课时15：听力篇章解题篇', required: true, status: '未知' },
  ])
  assert.equal(calls.length, 2)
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

const lessonDocument = { ...doc, url: 'https://ucontent.unipus.cn/_explorationpc_default/pc.html?cid=test' }
const lessonTitle = '课时14：听力篇章初始篇'
const lessonNodes = [
  { tag: 'span', text: lessonTitle, visible: true },
  { tag: 'video', attributes: { id: 'video_html5_api' }, visible: true },
]

test('学习器先核对课时，错误标题不会调用媒体接口', async () => {
  const { result, calls } = await execute({
    packageFile: learnerArtifact, tool: 'lesson_play', documents: [lessonDocument],
    args: { expected_lesson: '课时15：另一课时' },
    query: () => ({ ok: true, nodes: lessonNodes }),
  })
  assert.equal(result.status, 'lesson_changed')
  assert.deepEqual(calls.map(call => call.op), ['document.list', 'document.query'])
})

test('学习器通过宿主播放及观察结束，等待时长分段', async () => {
  let reads = 0, waits = 0
  const { result, calls } = await execute({
    packageFile: learnerArtifact, tool: 'lesson_play', args: { expected_lesson: lessonTitle, wait_seconds: 35 },
    host: ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') return { ok: true, nodes: lessonNodes }
      assert.equal(args.selector, '#video_html5_api')
      if (op === 'media.read') return { ok: true, paused: reads++ === 0, current: 20, duration: 55 }
      if (op === 'media.play') return { ok: true }
      if (op === 'media.wait') {
        assert.equal(args.timeoutMs, waits ? 5000 : 30000)
        return waits++ ? { ok: true, ended: true, paused: true, current: 55, duration: 55 } :
          { ok: true, paused: false, current: 50, duration: 55 }
      }
      assert.fail(op)
    },
  })
  assert.equal(result.status, 'media_ended')
  assert.match(result.message, /核对教程/)
  assert.equal(calls.filter(call => call.op === 'media.play').length, 1)
})

test('已经播放时不重启，学习器只能在独立的授权域读取', async () => {
  const { result, calls } = await execute({
    packageFile: learnerArtifact, tool: 'lesson_play',
    host: ({ op }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') return { ok: true, nodes: lessonNodes }
      assert.equal(op, 'media.read')
      return { ok: true, paused: false, current: 20, duration: 55 }
    },
  })
  assert.equal(result.status, 'playing')
  assert.equal(calls.length, 3)
  const wrongPage = await execute({ packageFile: learnerArtifact, tool: 'lesson_play' })
  assert.equal(wrongPage.result.status, 'wrong_page')
  assert.equal(wrongPage.calls.length, 1)
})

test('闲置提示只点一次并等到消失，持续遮挡和同名页面重载时保留进度', async () => {
  const idle = [
    { tag: 'div', visible: true, text: '由于你长时间未操作，请点确定继续使用。 确定' },
    { tag: 'button', visible: true, text: '确定', attributes: { id: '_mask_notice_id_123' } },
  ]
  for (const mode of ['delayed', 'stuck', 'reloaded']) {
    let clicked = false, waits = 0
    const { result, calls } = await execute({
      packageFile: learnerArtifact, tool: 'lesson_play', args: { expected_lesson: lessonTitle },
      host: ({op, args}) => {
        if (op === 'document.list') return { ok: true, documents: [clicked && mode === 'reloaded'
          ? { ...lessonDocument, loaderId: 'other' } : lessonDocument] }
        if (op === 'document.query') return {ok: true, nodes: [...lessonNodes, ...(waits >= 2 && mode === 'delayed' ? [] : idle)]}
        if (op === 'document.click') {
          assert.equal(clicked, false)
          assert.match(args.selector, /_mask_notice_id_/)
          clicked = true
          return { ok: true, dispatched: true }
        }
        if (op === 'browser.wait') { waits++; return {ok:true} }
        assert.equal(mode, 'delayed')
        assert.equal(op, 'media.read')
        return {ok:true, current: 3, duration: 30, paused:false}
      },
    })
    assert.equal(result.status, mode === 'delayed' ? 'playing' : mode === 'stuck' ? 'notice_required' : 'page_changed')
    assert.equal(calls.filter(row => row.op === 'document.click').length, 1)
    assert.equal(waits, mode === 'delayed' ? 2 : mode === 'stuck' ? 3 : 1)
  }
})

test('确认无限时学习提示后点击站内播放，其他提示保持原样', async () => {
  for (const limit of ['无限制', '30分钟']) {
    let noticeOpen = true, playing = false
    const { result, calls } = await execute({
      packageFile: learnerArtifact, tool: 'lesson_play', args: { expected_lesson: lessonTitle },
      host: ({ op, args }) => {
        if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
        if (op === 'document.query') return { ok: true, nodes: [
          ...lessonNodes,
          { tag: 'span', visible: true, attributes: { 'aria-label': 'play' } },
          ...(noticeOpen ? [
            { tag: 'div', visible: true, text: `!本单元学习时间：${limit}是否必修：必修我知道了`, attributes: { class: 'ant-modal-content' } },
            { tag: 'button', visible: true, text: '我知道了', attributes: { class: 'system-info-cloud-ok-button' } },
          ] : []),
        ] }
        if (op === 'media.read') return { ok: true, paused: !playing, duration: 20 }
        if (op === 'browser.wait') return { ok: true }
        assert.equal(op, 'document.click')
        assert.equal(limit, '无限制')
        if (args.selector.includes('system-info-cloud-ok-button')) noticeOpen = false
        else {
          assert.equal(noticeOpen, false)
          assert.equal(args.selector, '.controlLeft [aria-label="play"]')
          playing = true
        }
        return { ok: true }
      },
    })
    assert.equal(result.status, limit === '无限制' ? 'playing' : 'notice_required')
    assert.equal(calls.filter(call => call.op === 'document.click').length, limit === '无限制' ? 2 : 0)
  }
})

const secondLesson = '课时15：听力篇章解题篇'
const thirdLesson = '课时16：听力篇章训练1'
function learningMenu(completed) {
  const nodes = [{ index: 1, visible: true, text: lessonTitle, attributes: { class: 'pc-break-crumb-text' } }]
  for (const [index, name] of [lessonTitle, secondLesson, thirdLesson].entries()) {
    const marker = index === 1 || index === 0 && completed ? 'all' : 'half'
    nodes.push({ index: 2 + index * 2, visible: true, text: name, attributes: { class: 'pc-slider-menu-node' } })
    nodes.push({ index: 3 + index * 2, visible: true, attributes: { class: 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-' + marker } })
  }
  return nodes
}

test('课时目录直接返回网站完成标记，支持只读当前结果', async () => {
  const { result, calls } = await execute({
    packageFile: learnerArtifact, tool: 'lesson_outline', args: { current_only: true }, documents: [lessonDocument],
    query: args => ({ ok: true, nodes: args.selector.includes('pc-slider-menu-node') ? learningMenu(true) : [learningMenu(true)[0]] }),
  })
  assert.equal(result.progress, '已完成')
  assert.equal(result.title, lessonTitle)
  assert(!Object.hasOwn(result, 'lessons'))
  assert.deepEqual(calls.map(call => call.op), ['document.list', 'document.query', 'document.query'])
})

test('未确认网站进度时保持当前课时，完成后只打开下一未完成课时', async () => {
  for (const completed of [false, true]) {
    let selected = false
    const { result, calls } = await execute({
      packageFile: learnerArtifact, tool: 'lesson_next', args: { expected_lesson: lessonTitle },
      host: ({ op, args }) => {
        if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
        if (op === 'document.query') return {
          ok: true, nodes: selected ? [{ tag: 'span', text: thirdLesson, visible: true }] : learningMenu(completed),
        }
        assert.equal(op, 'document.click')
        assert.equal(args.nth, 3)
        selected = true
        return { ok: true }
      },
    })
    assert.equal(result.status, completed ? 'selected' : 'completion_pending')
    assert.equal(result.next, completed ? thirdLesson : undefined)
    assert.equal(calls.filter(call => call.op === 'document.click').length, completed ? 1 : 0)
  }
})

test('当前课时即使已完成，前序未完成或未知时也不向后跳', async () => {
  for (const marker of ['half', 'unknown']) {
    const nodes = learningMenu(false)
    nodes[0].text = secondLesson
    if (marker === 'unknown') nodes[2].attributes.class = 'pc-slider-menu-status-circle-clearfix'
    const { result, calls } = await execute({
      packageFile: learnerArtifact, tool: 'lesson_next', args: { expected_lesson: secondLesson },
      documents: [lessonDocument], query: () => ({ ok: true, nodes }),
    })
    assert.equal(result.status, 'completion_pending')
    assert.equal(result.next, lessonTitle)
    assert(!calls.some(call => call.op === 'document.click'))
  }
})

test('英文教程按单元区分同名任务，完整读取长目录并核对续课目标', async () => {
  const firstUnit = 'A break for fun'
  const nextUnit = 'Wild and wonderful'
  const task = 'Wrapping up'
  const current = `${firstUnit} / ${task}`
  const next = `${nextUnit} / ${task}`
  const sections = [
    { unit: firstUnit, tasks: [task, ...Array.from({ length: 69 }, (_, index) => `Task ${index + 1}`)] },
    { unit: nextUnit, tasks: [task, ...Array.from({ length: 8 }, (_, index) => `Task ${index + 1}`)] },
  ]
  let activeUnit = firstUnit
  let allDone = false
  let noticeOpen = true
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'browser.wait') return { ok: true }
    if (op === 'document.click') {
      if (args.selector.includes('system-info-cloud-ok-button')) {
        assert(noticeOpen)
        noticeOpen = false
        return { ok: true }
      }
      assert(!noticeOpen)
      assert.equal(args.nth, 71)
      assert.match(args.selector, /pc-slider-menu-micro/)
      activeUnit = nextUnit
      return { ok: true }
    }
    assert.equal(op, 'document.query')
    const node = (text, cls) => ({ visible: true, text, attributes: { class: cls } })
    const crumbs = ['新视野大学英语（第四版）视听说教程1', activeUnit, task].map(text => node(text, 'pc-break-crumb-text'))
    const active = 'pc-slider-menu-micro pc-menu-activity'
    const rows = args.selector.includes('pc-slider-menu-node') ? sections.flatMap(({ unit, tasks }) => [
      node(unit, 'unit-label-item'),
      ...tasks.flatMap(name => [
        node(name, unit === activeUnit && name === task ? active : 'pc-slider-menu-micro'),
        node('', `pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-${allDone || unit === firstUnit ? 'all' : 'half'}`),
      ]),
    ]) : [node(task, active), ...(args.selector.includes('pc-slider-menu-status-circle-clearfix')
      ? [node('', 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-' + (activeUnit === firstUnit ? 'all' : 'half'))]
      : []), ...(noticeOpen ? [
      node('! 本单元学习时间：无限制 是否必修：非必修 我知道了', 'ant-modal-content'),
      node('我知道了', 'system-info-cloud-ok-button'),
    ] : [])]
    const page = [...crumbs, ...rows]
    const offset = args.offset ?? 0
    return { ok: true, nodes: page.slice(offset, offset + args.limit).map((row, index) => ({ ...row, index: offset + index + 1 })),
      truncated: offset + args.limit < page.length }
  }
  const run = (tool, args = {}) => execute({ packageFile: learnerArtifact, tool, args, host })
  const first = (await run('lesson_outline')).result
  assert.equal(first.title, current)
  assert.equal(first.total, 79)
  assert.equal(first.next_offset, 60)
  const last = (await run('lesson_outline', { offset: first.next_offset })).result
  assert.equal(last.truncated, false)
  assert.equal(last.lessons.length, 19)
  assert.deepEqual(last.lessons[10], { title: next, status: '未完成' })

  const checkCurrent = async (title, progress) => {
    const brief = await run('lesson_outline', { current_only: true })
    assert.equal(brief.result.title, title)
    assert.equal(brief.result.progress, progress)
    assert.deepEqual(brief.calls.map(c => c.op), ['document.list', 'document.query'])
    assert(!brief.calls[1].args.selector.includes('pc-slider-menu-node'))
  }
  await checkCurrent(current, '已完成')
  const summary = (await run('lesson_outline', { summary_only: true })).result
  assert.equal(summary.completed, 70)
  assert.equal(summary.total, 79)
  assert.equal(summary.remaining, 9)
  assert.equal(summary.first_pending, next)
  assert.equal(summary.unknown, 0)
  assert.equal(summary.lessons, undefined)
  assert.equal(summary.next_offset, undefined)
  const selected = (await run('lesson_next', { expected_lesson: current })).result
  assert.equal(selected.status, 'selected')
  assert.equal(selected.next, next)
  await checkCurrent(next, '未完成')
  allDone = true
  const done = (await run('lesson_outline', { summary_only: true })).result
  assert.equal(done.completed, 79)
  assert.equal(done.remaining, 0)
  assert.equal(done.first_pending, undefined)
  const completed = (await run('lesson_study')).result
  assert.equal(completed.status, 'completed')
  assert.equal(completed.lessons, 79)
})

test('自评已标记完成时仍核对每一项，只勾选尚未选择的 Got it', async () => {
  const title = 'Unit 1 / Wrapping up'
  const checked = new Set([1])
  const node = (tag, text, cls, extra = {}) => ({ tag, text, visible: true, attributes: { class: cls, ...extra } })
  const crumbs = ['Book', 'Unit 1', 'Wrapping up'].map(text => node('span', text, 'pc-break-crumb-text'))
  const active = node('div', 'Wrapping up', 'pc-slider-menu-micro pc-menu-activity')
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'document.edit') {
      assert.deepEqual(args.edits.map(edit => edit.nth), [2, 1])
      assert(args.edits.every(edit => edit.selector.endsWith('[aria-label="border"]')))
      for (const { nth } of args.edits) {
        const unchecked = [1, 2, 3].filter(number => !checked.has(number))
        checked.add(unchecked[nth - 1])
      }
      return { ok: true }
    }
    assert.equal(op, 'document.query')
    let nodes = [...crumbs, active, node('div', '', 'ticket-view')]
    if (args.selector.includes('thead th')) {
      nodes = ['', 'Got it', 'Review'].map(text => node('th', text, 'ant-table-cell'))
      for (let index = 1; index <= 3; index++) {
        const label = checked.has(index) ? 'check-square' : 'border'
        nodes.push(node('tr', '', 'ant-table-row'), node('span', '', `anticon anticon-${label}`, { 'aria-label': label }))
      }
    } else if (args.selector.includes('pc-slider-menu-node')) {
      nodes = [...crumbs, node('span', 'Unit 1', 'unit-label-item'), active,
        node('span', '', 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-all')]
    }
    return { ok: true, nodes: nodes.map((row, index) => ({ ...row, index: index + 1 })) }
  }
  const run = () => execute({
    packageFile: learnerArtifact, tool: 'lesson_assessment', args: { expected_lesson: title, choice: 'got_it' }, host,
  })
  assert.equal((await run()).result.status, 'completed')
  assert.equal(checked.size, 3)
  const repeated = await run()
  assert.equal(repeated.result.status, 'completed')
  assert(!repeated.calls.some(call => call.op === 'document.edit'))
})

test('13 个听力填空分两批写入并核对最后一空，超过整组上限时不提交', async () => {
  const base = { packageFile: learnerArtifact, documents: [lessonDocument] }
  const div = (index, text, cls) => ({ index, tag: 'div', visible: true, text, attributes: { class: cls } })
  const submit = { index: 90, tag: 'a', visible: true, text: '提交', attributes: { class: 'btn' } }
  let count = 13
  const query = ({ selector, offset = 0, limit = 40 }) => {
    const all = selector.includes('question-number') ? [
      div(1, 'Listen and fill in the blanks.', 'component-htmlview content'),
      div(2, '', 'question-common-abs-reply'),
      div(3, 'Medical records', 'question-common-abs-scoop fill-blank-reply'),
      ...Array.from({ length: count }, (_, i) => [div(4 + i * 2, String(i + 1), 'question-number'),
        { index: 5 + i * 2, tag: 'input', visible: true }]).flat(), submit,
    ] : [lessonNodes[0], div(2, '', 'question-abs-basic-scoop-content'), submit]
    return { ok: true, nodes: all.slice(offset, offset + limit), truncated: offset + limit < all.length }
  }
  const { result } = await execute({ ...base, tool: 'lesson_exercise', query })
  assert.equal(result.question_count, 13)
  assert.equal(result.truncated, false)
  const batches = [], compared = []
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'document.query') return query(args)
    if (op === 'document.edit') { batches.push(args.edits.length); return { ok: true } }
    assert.equal(op, 'document.compare')
    compared.push(args.nth)
    return { ok: true, matches: args.nth !== 13 }
  }
  const answers = result.questions.map(({ number }) => ({ number, text: 'answer' }))
  const apply = group => execute({ ...base, tool: 'lesson_answer', args: { expected_lesson: lessonTitle, group, answers, advance: true }, host })
  assert.equal((await apply(result.group)).result.status, 'selection_mismatch')
  assert.deepEqual(batches, [12, 1])
  assert.deepEqual(compared, answers.map(row => row.number))
  count = 25
  const overflow = await execute({ ...base, tool: 'lesson_exercise', query })
  assert.equal(overflow.result.truncated, true)
  assert.equal((await apply(overflow.result.group)).result.status, 'group_changed')
  assert.deepEqual(batches, [12, 1])
})

test('开放填空把单个题组内的多个输入框关联到各自题号，共用一次材料', async () => {
  const div = (index, text, cls) => ({ index, tag: 'div', visible: true, text, attributes: { class: cls } })
  const submit = { index: 11, tag: 'a', visible: true, text: '提交', attributes: { class: 'btn' } }
  const query = ({ selector }) => {
    assert(selector.length <= 512)
    return { ok: true, nodes: selector.includes('scoop-input') || selector.includes('question-number') ? [
      div(1, 'Complete the dialogue with two examples.', 'component-htmlview content'),
      div(2, '', 'question-common-abs-reply'),
      div(3, 'At the weekend I like 1. My friend tries 2.', 'question-common-abs-scoop fill-blank-reply'),
      { ...div(4, '1', 'question-number'), visible: false }, { index: 5, tag: 'input', visible: true },
      div(7, '2', 'question-number'), { index: 8, tag: 'input', visible: true }, submit,
    ] : [lessonNodes[0], div(2, '', 'question-abs-basic-scoop-content'), submit] }
  }
  const base = { packageFile: learnerArtifact, documents: [lessonDocument] }
  const { result } = await execute({ ...base, tool: 'lesson_exercise', query })
  assert.equal(result.question_count, 2)
  assert.deepEqual(result.questions.map(row => [row.number, row.kind]), [[1, 'text'], [2, 'text']])
  const filled = await execute({ ...base, tool: 'lesson_exercise', query: args => {
    const receipt = query(args)
    if (!args.selector.includes('question-number')) return receipt
    assert(args.selector.includes('.placeholder'))
    receipt.nodes[2].text = 'At the weekend I like 1reading. My friend tries 2running.'
    receipt.nodes.push(div(4.5, 'reading', 'placeholder'), div(7.5, 'running', 'placeholder'))
    return receipt
  } })
  assert.equal(filled.result.group, result.group)
  const suggested = await execute({ ...base, tool: 'lesson_suggest',
    args: { expected_lesson: lessonTitle, group: result.group }, host: ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') return query(args)
      assert.equal(op, 'model.generate')
      const prompt = JSON.parse(args.prompt)
      assert.match(prompt.material, /Complete the dialogue.+My friend tries 2\./s)
      assert.deepEqual(prompt.questions.map(question => question.number), [1, 2])
      return { ok: true, text: '["reading","running"]' }
    },
  })
  assert.equal(suggested.result.status, 'suggested')
  assert.deepEqual(suggested.result.answers.map(answer => answer.text), ['reading', 'running'])
})

test('只有明确授权的整本流程才起草并发布讨论，发布后的完成以网站为准', async () => {
  let draft = '', posted = false, checkpoint
  let progressRecorded = true
  const item = (index, tag, text, cls, more = {}) => ({ index, tag, text, visible: true, attributes: { class: cls }, ...more })
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'document.query') {
      assert(args.selector.length <= 512)
      if (args.selector === '.pc-header-tasks-row .pc-task[title]') {
        return { ok: true, nodes: [item(1, 'div', 'Discussion 2', 'pc-task pc-header-task-activity')] }
      }
      if (args.selector.includes('pc-slider-menu-node')) {
        const nodes = learningMenu(posted && progressRecorded)
        if (progressRecorded) nodes.at(-1).attributes.class = 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-all'
        return { ok: true, nodes }
      }
      if (args.selector.includes('button.submit-btn')) return { ok: true, nodes: [
        item(1, 'div', 'What helps a group share ideas?', 'question-common-abs-material'),
        item(2, 'span', posted ? '（1条）' : '（0条）', 'count'),
        item(3, 'textarea', '', 'uai-bbs-ant-input', { hasValue: Boolean(draft) }),
        item(4, 'button', '发 布', 'submit-btn', { disabled: !draft }),
        ...(posted ? [item(5, 'span', '', 'mine')] : []),
      ] }
      return { ok: true, nodes: [lessonNodes[0], item(2, 'div', '', 'discussion-view')] }
    }
    if (op === 'workflow.checkpoint') { checkpoint = args.state; return { ok: true } }
    if (op === 'model.generate') return { ok: true, text: 'Give each person a turn to speak.' }
    if (op === 'document.fill') { draft = args.text; return { ok: true } }
    if (op === 'document.compare') return { ok: true, matches: draft === args.text }
    assert.equal(op, 'document.click')
    assert.equal(args.effect, 'submit')
    assert.equal(checkpoint.phase, 'discussion_submit')
    assert(draft)
    posted = true
    draft = ''
    return { ok: true }
  }
  const run = args => execute({ packageFile: learnerArtifact, tool: 'lesson_study', args, host })
  const deferred = await run({})
  assert.equal(deferred.result.remaining, 1)
  assert(!deferred.calls.some(call => ['model.generate', 'document.click'].includes(call.op)))
  const authorized = await run({ discussion: 'post' })
  assert.equal(authorized.result.status, 'completed')
  assert.equal(authorized.calls.filter(call => call.op === 'model.generate').length, 1)
  assert.equal(authorized.calls.filter(call => call.op === 'document.click').length, 1)
  progressRecorded = false
  const waiting = await execute({
    packageFile: learnerArtifact, tool: 'lesson_study', args: { discussion: 'post' }, host,
    resume: { state: { phase: 'next', postedTasks: [lessonTitle], deferred: [lessonTitle] } },
  })
  assert.equal(waiting.result.remaining, 2)
  assert.equal(waiting.result.title, lessonTitle)
  assert.match(waiting.result.message, /等待网站更新课时完成标记/)
  assert(!waiting.calls.some(call => ['model.generate', 'document.click'].includes(call.op)))
  const existing = await run({ discussion: 'post' })
  assert.equal(existing.result.workflowPending, true)
  assert.equal(checkpoint.phase, 'discussion_submit')
  assert.equal(checkpoint.title, lessonTitle)
  const resumed = await execute({
    packageFile: learnerArtifact, tool: 'lesson_study', args: { discussion: 'post' }, host,
    resume: { state: checkpoint },
  })
  assert.equal(resumed.result.workflowPending, true)
  assert.match(resumed.result.message, /尚未标记课时完成/)
  assert(!resumed.calls.some(call => ['model.generate', 'document.click', 'document.fill'].includes(call.op)))

  posted = false
  const discuss = expected_task => execute({
    packageFile: learnerArtifact, tool: 'lesson_discussion', args: { expected_lesson: lessonTitle, expected_task, discussion: 'post' }, host,
  })
  const mismatch = await discuss('Discussion 1')
  assert.equal(mismatch.result.status, 'needs_review')
  assert(!mismatch.calls.some(call => ['model.generate', 'document.click'].includes(call.op)))
  const sameTask = await discuss('Discussion 2')
  assert.equal(sameTask.result.status, 'posted')
  assert.equal(checkpoint.task, 'Discussion 2')
  assert.equal(sameTask.calls.filter(call => call.op === 'model.generate').length, 1)
  const verified = await discuss('Discussion 2')
  assert.equal(verified.result.status, 'posted')
  assert(!verified.calls.some(call => ['model.generate', 'document.click'].includes(call.op)))
})

test('同一课时有连续讨论时，核对已发布的第一项再进入第二项', async () => {
  let active = 1, draft = '', posted = false, noticeOpen = false
  const item = (tag, text, cls, more = {}) => ({ tag, text, visible: true, attributes: { class: cls }, ...more })
  const { result, calls } = await execute({
    packageFile: learnerArtifact, tool: 'lesson_study', args: { discussion: 'post' },
    host: ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') {
        if (args.selector.includes('pc-slider-menu-node')) return { ok: true, nodes: [
          { index: 1, ...item('span', lessonTitle, 'pc-break-crumb-text') },
          { index: 2, ...item('div', lessonTitle, 'pc-slider-menu-node') },
          { index: 3, ...item('span', '', `pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-${posted ? 'all' : 'half'}`) },
        ] }
        if (args.selector === '.pc-header-tasks-row .pc-task[title]') {
          return { ok: true, nodes: [1, 2].map(number => item('div', `Discussion ${number}`,
            `pc-task ${active === number ? 'pc-header-task-activity' : 'pc-header-task-default'}`, { selector: `#discussion-${number}` })) }
        }
        if (args.selector.includes('button.submit-btn')) return { ok: true, nodes: [
          item('div', `Question ${active}`, 'question-common-abs-material'),
          item('textarea', '', '', { hasValue: Boolean(draft) }),
          item('button', '发布', 'submit-btn', { disabled: !draft }),
          item('span', active === 1 || posted ? '1' : '0', 'count'),
          ...(active === 1 || posted ? [item('div', '', 'mine')] : []),
        ] }
        return { ok: true, nodes: [
          lessonNodes[0], item('div', '', 'discussion-view'),
          ...(noticeOpen ? [
            item('div', '本单元学习时间：无限制 是否必修：非必修 我知道了', 'ant-modal-content'),
            item('button', '我知道了', 'system-info-cloud-ok-button'),
          ] : []),
        ] }
      }
      if (op === 'workflow.checkpoint') {
        if (active === 1 && args.state.phase === 'discussion_submit') noticeOpen = true
        return { ok: true }
      }
      if (op === 'browser.wait') return { ok: true }
      if (op === 'model.generate') {
        assert.equal(args.prompt, 'Question 2')
        return { ok: true, text: 'Discussion 2 response.' }
      }
      if (op === 'document.fill') { draft = args.text; return { ok: true } }
      if (op === 'document.compare') return { ok: true, matches: draft === args.text }
      assert.equal(op, 'document.click')
      if (args.selector.includes('system-info-cloud-ok-button')) noticeOpen = false
      else if (args.selector === '#discussion-2') {
        assert.equal(noticeOpen, false)
        active = 2
      }
      else {
        assert.equal(args.effect, 'submit')
        assert.equal(active, 2)
        posted = true
        draft = ''
      }
      return { ok: true }
    },
  })
  assert.equal(result.status, 'completed', result.message)
  assert.equal(calls.filter(call => call.op === 'model.generate').length, 1)
  assert.deepEqual(calls.filter(call => call.op === 'document.click').map(call => call.args.effect), [undefined, undefined, 'submit'])
})

test('依据练习回执跨分组进入课后讨论，恢复时不复用课前同名讨论的回执', async () => {
  let section = 'While you listen'
  const item = (text, cls) => ({ tag: 'div', text, visible: true, selector: '#' + cls, attributes: { class: cls, title: text } })
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'workflow.checkpoint' || op === 'browser.wait') return { ok: true }
    if (op === 'document.click') {
      assert.equal(args.selector, '.pc-tab-view-container[title="After you listen"]')
      section = 'After you listen'
      return { ok: true }
    }
    assert.equal(op, 'document.query')
    assert(Buffer.byteLength(args.selector) <= 512)
    if (args.selector.includes('pc-slider-menu-node')) return { ok: true, nodes: [
      { index: 1, ...item(lessonTitle, 'pc-break-crumb-text') }, { index: 2, ...item(lessonTitle, 'pc-slider-menu-node') },
      { index: 3, ...item('', 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-half') },
    ] }
    if (args.selector === '.pc-header-tasks-row .pc-task[title]') return { ok: true, nodes: [
      item(section.startsWith('While') ? 'Exercise 3' : 'Discussion 1', 'pc-task pc-header-task-activity'),
    ] }
    return { ok: true, nodes: [
      lessonNodes[0], item(section, 'pc-header-tab-activity'),
      ...['Before you listen', 'While you listen', 'After you listen'].map(title => item(title, 'pc-tab-view-container')),
      ...(section.startsWith('While')
        ? [item('提交时间：12-15 08:15:49', 'course-page-tip-time'), { ...item('继续学习', 'btn'), tag: 'a' }]
        : [item('', 'discussion-view')]),
    ] }
  }
  const base = { packageFile: learnerArtifact, host }
  const study = await execute({ ...base, tool: 'lesson_study' })
  assert.equal(section, 'After you listen')
  assert.equal(study.result.status, 'needs_review')
  assert.match(study.result.message, /讨论/)
  const args = { expected_lesson: lessonTitle, expected_task: 'Discussion 1', discussion: 'post' }
  const resume = { state: { phase: 'discussion_submit', title: lessonTitle, task: 'Discussion 1', section: 'Before you listen' } }
  const checked = await execute({ ...base, tool: 'lesson_discussion', args, resume })
  assert.equal(checked.result.status, 'needs_review')
  assert.match(checked.result.message, /原讨论/)
  assert(!checked.calls.some(call => call.op === 'document.click' || call.op === 'model.generate'))
})

test('仅 App 支持的题型立即返回当前任务，不空等、不跳课、不发模型请求', async () => {
  const node = (text, cls) => ({tag:'div', text, visible:true, attributes:{class:cls}})
  let saved
  const host = ({op,args}) => {
    if (op === 'document.list') return {ok:true, documents:[lessonDocument]}
    if (op === 'workflow.checkpoint') { saved = args.state; return {ok:true} }
    assert.equal(op,'document.query')
    assert(args.selector.length <= 512)
    if (args.selector.includes('pc-slider-menu-node')) return {ok:true, nodes:[
      node(lessonTitle,'pc-break-crumb-text'),node(lessonTitle,'pc-slider-menu-node'),
      node('','pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-half'),
    ].map((n,index) => ({ ...n, index:index+1 }))}
    if (args.selector.includes('pc-header-tasks-row')) return {ok:true,nodes:[node('Talk with AI 1','pc-task pc-header-task-activity')]}
    if (args.selector.includes('.question-wrap>div:only-child')) return {ok:true,nodes:[node('该题型暂不支持pc端，请在app端查看','')]}
    return {ok:true,nodes:[lessonNodes[0],node('Role-play','pc-header-tab-activity'),
      node('本单元学习时间：无限制 是否必修：非必修 我知道了','ant-modal-content')]}
  }
  const {result} = await execute({packageFile:learnerArtifact,tool:'lesson_study',host})
  assert.equal(result.app_required,true,result.message)
  assert.equal(result.task,'Talk with AI 1')
  assert.equal(result.remaining,1)
  assert.equal(result.workflowPending,true)
  assert.equal(saved.title,lessonTitle)
})

test('学习目标页允许延迟回执，当前标记和完整目录缺一不可', async () => {
  const node = (text, cls) => ({ tag: 'div', text, visible: true, attributes: { class: cls } })
  const run = async (confirm) => {
    let reads = 0
    const host = ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'browser.wait') return { ok: true }
      assert.equal(op, 'document.query')
      const crumb = node(lessonTitle, 'pc-break-crumb-text')
      const status = all => node('', 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-' + (all ? 'all' : 'half'))
      if (args.selector.includes('pc-slider-menu-node')) return { ok: true, nodes: [
        crumb, node(lessonTitle, 'pc-slider-menu-node'), status(confirm && reads >= 2),
      ].map((n, index) => ({ ...n, index: index + 1 })) }
      if (args.limit === 12) return { ok: true, nodes: [crumb, status(++reads >= 2)] }
      if (args.selector.includes('.question-wrap>div:only-child')) return { ok: true, nodes: [] }
      return { ok: true, nodes: [crumb, node('Learning objectives', 'pc-tab-view-container pc-header-tab-activity')] }
    }
    return execute({ packageFile: learnerArtifact, tool: 'lesson_study', host })
  }
  assert.equal((await run(true)).result.status, 'completed')
  assert.equal((await run(false)).result.status, 'needs_review')
})

test('逐项核对末尾 Talk with AI 并保存例外，恢复后仍保留真实未完成数', async () => {
  const node = (text, cls, tag='div') => ({tag,text,visible:true,selector:'.tab',attributes:{class:cls}})
  let saved, active = 0, clicked = 0, status = 'half', last = 'Talk with AI 2'
  const host = ({op,args}) => {
    if (op === 'document.list') return {ok:true,documents:[lessonDocument]}
    if (op === 'workflow.checkpoint') { saved = structuredClone(args.state); return {ok:true} }
    if (op === 'browser.wait') return {ok:true}
    if (op === 'document.click') { assert.equal(args.selector,'.tab'); active++; clicked++; return {ok:true} }
    assert.equal(op,'document.query')
    if (args.selector.includes('pc-slider-menu-node')) return {ok:true,nodes:[
      node(lessonTitle,'pc-break-crumb-text'),node(lessonTitle,'pc-slider-menu-node'),
      node('','pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-'+status),
    ].map((n,index)=>({...n,index:index+1}))}
    if (args.selector.includes('pc-header-tasks-row')) return {ok:true,nodes:['Talk with AI 1',last].map((t,i)=>
      node(t,'pc-task'+(i===active?' pc-header-task-activity':'')))}
    if (args.selector.includes('.question-wrap>div:only-child')) return {ok:true,nodes:[node('该题型暂不支持pc端，请在app端查看','')]}
    return {ok:true,nodes:[lessonNodes[0],node('Role-play','pc-tab-view-container pc-header-tab-activity')]}
  }
  const run = (args={},resume) => execute({packageFile:learnerArtifact,tool:'lesson_study',host,args,resume})
  assert.equal((await run({pause_on_app:true})).result.status,'needs_review')
  last = 'Exercise 4'
  assert.equal((await run()).result.status,'needs_review')
  assert.equal(clicked,0)
  last = 'Talk with AI 2'
  const {result} = await run()
  assert.equal(clicked,1)
  assert.equal(result.status,'desktop_complete',result.message)
  assert.equal(result.app_only_tasks,2)
  assert.equal(result.remaining,1)
  assert.deepEqual(result.app_lessons,[lessonTitle])
  assert.equal((await run({}, {state:saved})).result.status,'desktop_complete')
  assert.equal(clicked,1)
  status = 'all'
  assert.equal((await run({}, {state:saved})).result.status,'completed')
})

test('只提交已上传的指定作品，页面变化和无回执时不重放', async () => {
  const node = (cls, text, tag = 'div') => ({ tag, visible: true, text, attributes: { class: cls } })
  const args = { expected_lesson: lessonTitle, expected_section: 'Present ideas', expected_task: 'Step 2', file_name: 'practice.mp3' }
  for (const mode of ['success','wrong','loading','zero','changed','missing','duplicate','prefix','resized','noSize']) {
    let clicks = 0, saved, reads = 0
    const host = ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'workflow.checkpoint') { saved = structuredClone(args.state); return { ok: true } }
      if (op === 'browser.wait') return { ok: true }
      if (op === 'document.click') { clicks++; assert.equal(args.effect, 'submit'); return { ok: true } }
      assert.equal(op, 'document.query')
      if (args.selector.includes('pc-header-tasks-row')) return { ok: true, nodes: [node('pc-task pc-header-task-activity', 'Step 2')] }
      if (args.selector.includes('.media-list')) {
        reads++
        const file = mode === 'wrong' || (mode === 'changed' && reads > 1) ? 'other.mp3' : 'practice.mp3'
        assert.match(args.selector, /\.media-name/)
        assert.match(args.selector, /\.media-size/)
        const size = mode === 'zero' ? '0 kb' : mode === 'resized' && reads > 1 ? '12kb' : '13.5kb'
        return { ok: true, nodes: [node('layout-direction-container', 'Upload your recordings.'),
          node('media-wrap', 'audio' + file + size),
          node(mode === 'loading' ? 'media-status-loading' : 'media-status-done','audio'),
          node('media-name', mode === 'prefix' ? file + '1' : file),
          ...(mode === 'duplicate' ? [node('media-name',file)] : []),
          ...(mode === 'noSize' ? [] : [node('media-size',size)]),node('btn','提交','a')] }
      }
      const receipt = clicks && mode === 'success'
      return { ok: true, nodes: [lessonNodes[0],node('pc-tab-view-container pc-header-tab-activity','Present ideas'),
        ...(receipt ? [node('course-page-tip-time', '提交时间：12-10 12:00')] : []),node('btn',receipt ? '继续学习' : '提交','a')] }
    }
    const run = resume => execute({ packageFile: learnerArtifact, tool: 'lesson_submit_work', args, host, resume })
    const x = await run()
    assert.equal(x.result.status, mode === 'success' ? 'submitted' : 'needs_review', mode)
    if (saved) await run({ state: saved })
    assert.equal(clicks, ['success','missing'].includes(mode) ? 1 : 0)
  }
})

test('视频配音区分逐句回放和示范，视频未结束不提交', async () => {
  const node = (tag, cls, text = '') => ({ tag, visible: true, text, attributes: { class: cls } })
  const button = node('a', 'btn', '提交')
  const recorder = node('div', 'ucomp-recorder')
  const replay = node('audio', 'unipus-audio-h5')
  const section = node('div', 'pc-tab-view-container pc-header-tab-activity', 'After you view')
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'media.read') return args.selector === 'video'
      ? { ok: true, paused: true, ended: false, current: 2, duration: 13 }
      : { ok: true, ready: 1, duration: 4 }
    assert.equal(op, 'document.query')
    assert.ok(Buffer.byteLength(args.selector) <= 512)
    if (args.selector.includes('pc-header-tasks-row')) return { ok: true, nodes: [node('div', 'pc-task pc-header-task-activity', 'Exercise 1')] }
    if (args.selector.includes('audio-control-wave')) return { ok: true, nodes: [
      node('div', 'component-htmlview', 'A first line.'), recorder, replay, node('span', 'audio-control-wave'),
      node('div', 'component-htmlview', 'A second line.'), recorder, replay, node('span', 'audio-control-wave disabled'), button,
    ].map((n, index) => ({ ...n, index: index + 1 })) }
    if (args.selector.includes('ucomp-recorder')) return { ok: true, nodes: [recorder, recorder] }
    return { ok: true, nodes: [lessonNodes[0], section, node('video',''), replay, replay, button] }
  }
  const common = { packageFile: learnerArtifact, host }
  const x = await execute({ ...common, tool: 'lesson_exercise', args: { include_material: true } })
  assert.equal(x.result.recording_kind, 'dubbing')
  assert.deepEqual(x.result.missing_recordings, [2])
  assert.deepEqual(x.result.reading_prompts, ['A first line.', 'A second line.'])
  const y = await execute({ ...common, tool: 'lesson_submit_recordings', args: {
    expected_lesson: lessonTitle, expected_section: 'After you view', expected_task: 'Exercise 1', count: 2, source: 'course_sample',
  } })
  assert.equal(y.result.status, 'needs_review')
  assert.match(y.result.message, /播完配音视频/)

  // 末句自动暂停后还剩 136ms。等待事件不能代替重新读取 ended，缺少回放时仍不可提交。
  for (const ended of [false, true]) {
    let played = 0, waited = false
    const z = await execute({ ...common, tool: 'lesson_submit_recordings', args: {
      expected_lesson: lessonTitle, expected_section: 'After you view', expected_task: 'Exercise 1', count: 2, source: 'course_sample',
    }, host: call => {
      if (call.op === 'media.read' && call.args.selector === 'video') {
        return { ok: true, paused: true, ended: waited && ended, current: waited && ended ? 35.735 : 35.599, duration: 35.735 }
      }
      if (call.op === 'media.play') { played++; return { ok: true } }
      if (call.op === 'media.wait') { waited = true; return { ok: true, ended: true } }
      return host(call)
    } })
    assert.equal(played, 1)
    assert.equal(waited, true)
    assert.equal(z.result.status, 'needs_review')
    assert.match(z.result.message, ended ? /回放数量/ : /播完配音视频/)
  }
})

test('跟读题保留课时，不转写示范或提交空录音', async () => {
  const node = (index, text, cls, tag = 'div') => ({ index, tag, text, visible: true, attributes: { class: cls } })
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'workflow.checkpoint') return { ok: true }
    assert.equal(op, 'document.query')
    assert(args.selector.length <= 512)
    if (args.selector.includes('pc-slider-menu-node')) return { ok: true, nodes: [
      node(1, lessonTitle, 'pc-break-crumb-text'), node(2, lessonTitle, 'pc-slider-menu-node'),
      node(3, '', 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-half'),
    ] }
    if (args.selector.includes('pc-header-tasks-row')) return { ok: true, nodes: [node(1, 'Vocabulary', 'pc-task pc-header-task-activity')] }
    assert(args.selector.includes('.record-button-group'))
    return { ok: true, nodes: [
      lessonNodes[0], node(2, 'After you view', 'pc-header-tab-activity'),
      ...Array.from({ length: 8 }, (_, i) => node(i + 3, '', 'record-button-group')),
      node(11, '提 交', 'btn', 'a'),
    ] }
  }
  const base = { packageFile: learnerArtifact, host }
  const exercise = await execute({ ...base, tool: 'lesson_exercise' })
  assert.equal(exercise.result.status, 'recording_required')
  assert.match(exercise.result.message, /After you view.*Vocabulary.*8 项录音/)
  const job = await execute({ ...base, tool: 'lesson_study' })
  assert.equal(job.result.status, 'needs_review')
  assert.equal(job.result.workflowPending, true)
  assert.equal(job.result.remaining, 1)
})

test('跟读原音顺序播放一次，遇到中断、换题或缺失时停止，不触碰录音和提交', async () => {
  for (const mode of ['complete', 'resume', 'failed', 'changed', 'missing']) {
    const page = speakingPage('partial')
    const order = []
    let reads = 0
    const { result, calls } = await execute({ packageFile: learnerArtifact, tool: 'lesson_play',
      args: { expected_lesson: lessonTitle, originals: true }, host: ({ op, args }) => {
        if (op === 'document.query' && args.selector.includes('.audio-origin')) {
          reads++
          return { ok: true, nodes: (mode === 'missing' ? [1] : [1, 2]).map(i => ({
            tag: 'audio', attributes: { src: 'demo-' + i + (mode === 'changed' ? reads : '') },
          })) }
        }
        if (op.startsWith('media.')) {
          assert.match(args.selector, /\.audio-origin audio$/)
          if (op === 'media.read') return {ok:true, paused:true, ended:mode === 'resume' && args.nth === 1, duration:2}
          if (op === 'media.play') { order.push(args.nth); return {ok:true, paused:false, ended:false} }
          assert.equal(op, 'media.wait')
          assert.equal(args.until, 'ended')
          return {ok:true, ended:mode !== 'failed', event:mode === 'failed' ? 'error' : 'ended', duration:2}
        }
        return page.host({ op, args })
      } })
    assert.deepEqual(order, {complete:[1,2],resume:[2],failed:[1],changed:[1],missing:[]}[mode])
    assert.equal(result.status, {complete:'media_ended',resume:'media_ended',failed:'play_failed',changed:'page_changed',missing:'unavailable'}[mode])
    assert.equal(result.originals_played, {complete:2,resume:2,failed:0,changed:1,missing:0}[mode])
    assert(!calls.some(call => ['document.click','media.transcribe','model.generate'].includes(call.op)))
  }
})

test('跟读源一直没有媒体元数据时返回加载状态，避免挂在播放请求上', async () => {
  const page = speakingPage('partial')
  const {result, calls} = await execute({packageFile:learnerArtifact, tool:'lesson_play', args:{originals:true}, host:({op,args}) => {
    if (op === 'document.query' && args.selector.includes('.audio-origin'))
      return {ok:true, nodes:[1,2].map(i => ({tag:'audio', attributes:{src:'sample-' + i}}))}
    if (op === 'media.read') return {ok:true, paused:true, ended:false, duration:0, ready:0}
    return page.host({op,args})
  }})
  assert.equal(result.status, 'loading')
  assert.equal(result.originals_played, 0)
  assert.equal(calls.filter(c => c.op === 'browser.wait').length, 3)
  assert(!calls.some(c => c.op === 'media.play'))
})

test('示范加载中断时保留未播放序号，恢复后不重播，完成后清除序号', async () => {
  const page = speakingPage('partial')
  const played = []
  let loading = true
  const host = ({op,args}) => {
    if (op === 'document.query' && args.selector.includes('.audio-origin'))
      return {ok:true, nodes:[1,2].map(i => ({tag:'audio', attributes:{src:'sample-' + i}}))}
    if (args.selector?.includes('.audio-origin')) {
      if (op === 'media.read') return {ok:true, paused:true, ended:false, ready:loading && args.nth === 2 ? 0 : 4}
      if (op === 'media.play') { played.push(args.nth); return {ok:true, paused:false} }
      assert.equal(op, 'media.wait')
      return {ok:true, ended:true, event:'ended', duration:2}
    }
    const result = page.host({op,args})
    if (op === 'document.query' && args.selector.includes('.audio-replay'))
      result.nodes[3].attributes.class += ' disabled'
    return result
  }
  const base = { packageFile:learnerArtifact, tool:'lesson_study', host }
  const first = await execute(base)
  assert.match(first.result.message, /第 2 条原音尚未加载/)
  assert.equal(page.saved().nextOriginal, 2)
  loading = false
  await execute({...base, resume:{state:page.saved()}})
  assert.equal(page.saved().nextOriginal, undefined)
  await execute({...base, resume:{state:page.saved()}})
  assert.deepEqual(played, [1,2])
  assert.equal(page.clicks(), 0)
})

test('整本流程只播缺项的原音，复查回放，恢复时不重复连播', async () => {
  const page = speakingPage('partial')
  const played = []
  const host = ({ op, args }) => {
    if (op === 'document.query' && args.selector.includes('.audio-origin')) {
      return {ok:true, nodes:[1,2].map(i => ({tag:'audio', attributes:{src:'sample-' + i}}))}
    }
    if (args.selector?.includes('.audio-origin')) {
      if (op === 'media.read') return {ok:true, paused:true, ended:false}
      if (op === 'media.play') { played.push(args.nth); return {ok:true, paused:false} }
      assert.equal(op, 'media.wait')
      return {ok:true, ended:true, event:'ended', duration:3}
    }
    return page.host({op,args})
  }
  const base = { packageFile: learnerArtifact, tool: 'lesson_study', host }
  const first = await execute(base)
  assert.match(first.result.message, /1 条课件原音/)
  assert.deepEqual(first.result.missing_recordings, [2])
  assert.equal(page.saved().phase, 'recording')
  const second = await execute({ ...base, resume: { state: page.saved() } })
  assert.deepEqual(second.result.missing_recordings, [2])
  assert.deepEqual(played, [2])
  assert.equal(page.clicks(), 0)
})

test('开放口语读取限时与题目，只生成一次示例，已录音或换题后不重复处理', async () => {
  const base = { packageFile: learnerArtifact }
  const row = (index, cls, text, tag = 'div') => ({ index, tag, visible: true, text, attributes: {class:cls} })
  let draft = false, changed = false, calls = 0
  const prompt = 'How would you introduce tea?'
  const host = ({op,args}) => {
    if (op === 'document.list') return {ok:true, documents:[lessonDocument]}
    if (op === 'model.generate') {
      assert.deepEqual(JSON.parse(args.prompt), {question:prompt, seconds:120})
      calls++
      return {ok:true,text:'Tea is a symbol of hospitality.'}
    }
    if (op === 'media.read') {
      assert.match(args.selector, /oral-personal-state__reply/)
      return {ok:true, ready:4, duration:11}
    }
    assert.equal(op,'document.query')
    if (args.selector.includes('pc-header-tasks-row')) return {ok:true,nodes:[row(1,'pc-task pc-header-task-activity','Exercise 2')]}
    if (args.selector.includes('oral-personal-state-sentence-container')) return {ok:true,nodes:[
      row(1,'component-htmlview',changed && calls > 1 ? 'Other' : prompt),row(2,'record-button-group',''),
      ...(draft ? [row(3,'','','audio')] : [row(3,'count-down-time','02:00')]),row(4,'btn','提 交','a'),
    ]}
    const idle = {...row(6,'','确定','button'),attributes:{id:'_mask_notice_id_1'}}
    return {ok:true,nodes:[lessonNodes[0],row(2,'pc-header-tab-activity','After you view'),row(3,'record-button-group',''),row(4,'btn','提交','a'),
      ...(calls ? [row(5,'','由于你长时间未操作，请点确定继续使用。 确定'),idle] : [])]}
  }
  const read = await execute({...base,host,tool:'lesson_exercise',args:{include_material:true}})
  assert.equal(read.result.speaking_prompt,prompt)
  assert.equal(read.result.time_limit_seconds,120)
  assert.equal(read.result.recording_kind,'spoken_response')
  assert.equal(read.result.reading_prompts,undefined)
  const suggest = group => execute({...base,host,tool:'lesson_suggest',args:{expected_lesson:lessonTitle, group,apply:true}})
  assert.equal((await suggest('old')).result.status,'group_changed')
  assert.equal(calls,0)
  assert.equal((await suggest(read.result.group)).result.status,'suggested')
  changed = true
  assert.equal((await suggest(read.result.group)).result.status,'group_changed')
  draft = true
  assert.equal((await suggest(read.result.group)).result.status,'recording_ready')
  assert.equal(calls,2)
})

function speakingPage(mode, previous = '') {
  const n = (index, cls, text = '', tag = 'div', attrs = {}) => ({ index, tag, text, visible: true, attributes: { class: cls, ...attrs } })
  const button = n(9, 'btn', '提 交', 'a')
  const rows = [n(2, 'record-button-group'), n(6, 'record-button-group')]
  let saved, clicks = 0, submitted = false
  function host({ op, args }) {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'workflow.checkpoint') { saved = args.state; return { ok: true } }
    if (op === 'browser.wait') return { ok: true }
    if (op === 'media.read') {
      assert.match(args.selector, /\.audio-replay audio$/)
      return { ok: true, ready: 4, duration: mode === 'empty' && args.nth === 2 ? 0 : 1.6 }
    }
    if (op === 'document.click') {
      assert.equal(args.effect, 'submit')
      assert.equal(saved.phase, 'advance')
      assert.equal(saved.recording, true)
      if (clicks === 0) assert.equal(args.nth, previous ? 2 : 1)
      clicks++
      if (mode === 'confirmed' && clicks === 2) submitted = true
      return { ok: true }
    }
    assert.equal(op, 'document.query')
    assert(args.selector.length <= 512)
    if (args.selector.includes('pc-slider-menu-node')) return { ok: true, nodes: [
      n(1, 'pc-break-crumb-text', lessonTitle), n(2, 'pc-slider-menu-node', lessonTitle),
      n(3, 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-' + (submitted ? 'all' : 'half')),
    ] }
    if (args.selector.includes('pc-header-tasks-row')) return { ok: true, nodes: [n(1, 'pc-task pc-header-task-activity', 'Vocabulary')] }
    if (args.selector.includes('.audio-replay')) return { ok: true, nodes: [
      n(1, 'component-htmlview', 'tea ceremony'), rows[0], n(3, '', '', 'audio', {src:'blob:one'}), n(4, 'audio-control-wave'),
      n(5, 'component-htmlview', mode === 'changed' && saved ? 'different' : 'oolong tea'),
      rows[1], n(7, '', '', 'audio', {src:'blob:two'}), n(8, 'audio-control-wave' + (mode === 'partial' ? ' disabled' : '')),
      ...(previous ? [n(8, 'btn', previous, 'a')] : []), button,
    ] }
    return { ok: true, nodes: [lessonNodes[0], n(2, 'pc-header-tab-activity', 'After you view'),
      ...(submitted ? [n(3, 'course-page-tip-time', '提交时间：12-15 09:00'), n(4, 'btn', '继续学习', 'a')] : [...rows, button]),
      ...(mode === 'confirmed' && clicks === 1 ? [
        n(10, 'ant-modal-content', '!本单元仅记录第一次作答的得分，确定提交吗？取 消确 定'),
        n(11, 'system-info-cloud-ok-button', '确 定', 'button'),
      ] : []),
    ] }
  }
  return { host, saved: () => saved, clicks: () => clicks }
}

test('录音延迟到达时只等待指定项，复核题组变化和超时，不重录或提交', async () => {
  for (const mode of ['ready','late','timeout','changed']) {
    const before = speakingPage('partial'), after = speakingPage('confirmed')
    let waits = 0
    const host = command => {
      const {op,args} = command
      if (op === 'browser.wait') { waits++; return {ok:true} }
      const ready = mode === 'ready' || (mode !== 'timeout' && waits >= 3)
      if (op === 'media.read' && args.nth === 2 && !ready) return {ok:true, ready:0, duration:0}
      const result = (ready ? after : before).host(command)
      if (mode === 'changed' && ready && args.selector?.includes('.audio-replay') && result.nodes)
        result.nodes[0].text = 'changed'
      return result
    }
    const {result,calls} = await execute({packageFile:learnerArtifact,tool:'lesson_exercise',args:{wait_for_recording:2},host})
    assert.equal(result.status, mode === 'changed' ? 'page_changed' : mode === 'timeout' ? 'recording_required' : 'recording_ready')
    assert.equal(waits, mode === 'ready' ? 0 : mode === 'timeout' ? 9 : 3)
    assert(!calls.some(c => c.op === 'document.click' || c.op === 'model.generate'))
    assert(calls.filter(c => c.op === 'media.read' && c.args.nth === 1).length <= 2)
  }
})

test('跟读末页只允许上一题与唯一提交并列，重复提交、未知控件或缺少录音均不点击', async () => {
  for (const [mode, previous, clicks] of [['confirmed', '上一题', 2], ['confirmed', '提交', 0], ['confirmed', '下一题', 0], ['partial', '上一题', 0]]) {
    const page = speakingPage(mode, previous)
    const { result } = await execute({ packageFile: learnerArtifact, tool: 'lesson_study', host: page.host })
    assert.equal(page.clicks(), clicks, result.message)
    assert.equal(result.status, clicks ? 'completed' : 'needs_review')
  }
})

test('跟读进度只核对可播放的个人录音，按需读取英文，不返回音频地址', async () => {
  for (const mode of ['partial', 'empty']) {
    const page = speakingPage(mode)
    const base = { host: page.host, packageFile: learnerArtifact }
    const { result } = await execute({ ...base, tool: 'lesson_exercise', args: { include_material: true } })
    assert.deepEqual(result.missing_recordings, [2])
    assert.deepEqual(result.reading_prompts, ['tea ceremony', 'oolong tea'])
    assert(!JSON.stringify(result).includes('blob:'))
    const brief = await execute({ ...base, tool: 'lesson_exercise' })
    assert(!('reading_prompts' in brief.result))
    const job = await execute({ ...base, tool: 'lesson_study' })
    assert.equal(job.result.status, 'needs_review')
    assert.equal(job.result.recording_count, 2)
    assert.deepEqual(job.result.missing_recordings, [2])
    assert(!('reading_prompts' in job.result))
    assert.equal(page.clicks(), 0)
  }
})

test('跟读提交前重读题组，提交中断后不重复提交，核对网页回执后再完成', async () => {
  for (const mode of ['changed', 'interrupted', 'confirmed']) {
    const page = speakingPage(mode)
    const run = resume => execute({ packageFile: learnerArtifact, tool: 'lesson_study', host: page.host, resume })
    const job = await run()
    assert.equal(job.result.status, mode === 'confirmed' ? 'completed' : 'needs_review', job.result.message)
    if (mode === 'interrupted') {
      const resumed = await run({ state: page.saved() })
      assert.equal(resumed.result.status, 'needs_review')
      assert.match(resumed.result.message, /录音提交/)
    }
    assert.equal(page.clicks(), mode === 'confirmed' ? 2 : mode === 'changed' ? 0 : 1)
  }
})

test('已标记的示范回放不会计入作答，页面重绘后仍需更换录音', async () => {
  const page = speakingPage('confirmed')
  let tagged = true, replaced = false
  const host = cmd => {
    const result = page.host(cmd)
    if (cmd.op === 'document.query' && cmd.args.selector.includes('.audio-replay')) {
      const audio = result.nodes.find(n => n.tag === 'audio')
      if (tagged) audio.attributes.class = 'zerror-demo-recording'
      if (replaced) audio.attributes.src = 'blob:replacement'
    }
    return result
  }
  const base = { packageFile: learnerArtifact, tool: 'lesson_study', host }
  const demo = await execute(base)
  assert.deepEqual(demo.result.missing_recordings, [1])
  assert.match(demo.result.message, /排除 1 条示范/)
  const resume = { state: page.saved() }
  assert(!JSON.stringify(resume).includes('blob:'))
  tagged = false
  const redrawn = await execute({ ...base, resume })
  assert.deepEqual(redrawn.result.missing_recordings, [1])
  assert.equal(page.clicks(), 0)
  replaced = true
  const recorded = await execute({ ...base, resume })
  assert.equal(recorded.result.status, 'completed', recorded.result.message)
  assert.equal(page.clicks(), 2)
})

test('单组提交需要准确的课时、分组、任务、数量、来源和回放，不重试不确定提交', async () => {
  const args = {expected_lesson:lessonTitle, expected_section:'After you view',expected_task:'Vocabulary',count:2,source:'course_sample'}
  for (const [mode, patch, expected] of [
    ['confirmed', {}, 2], ['partial', {}, 0], ['empty', {}, 0], ['changed', {}, 0],
    ['confirmed', {count:1}, 0], ['confirmed', {source:'practice_speech'}, 0], ['confirmed', {source:'own_recording'}, 0],
    ['confirmed', {expected_task:'Exercise 1'}, 0], ['confirmed', {expected_section:'Before you view'}, 0],
    ['confirmed', {expected_lesson:'other'}, 0], ['interrupted', {}, 1],
  ]) {
    const page = speakingPage(mode)
    const host = cmd => {
      const r = page.host(cmd)
      if (cmd.op === 'document.query' && cmd.args.selector.includes('.audio-replay'))
        r.nodes.find(n => n.tag === 'audio').attributes.class = 'zerror-demo-recording'
      return r
    }
    const run = resume => execute({packageFile:learnerArtifact, tool:'lesson_submit_recordings',args:{...args,...patch},host,resume})
    const {result} = await run()
    assert.equal(result.status,expected === 2 ? 'submitted' : 'needs_review',result.message)
    if (result.workflowPending) await run({state:page.saved()})
    assert.equal(page.clicks(),expected)
  }
})

test('跟读恢复绑定原题组，录好后从同一位置继续，换页不提交', async () => {
  const incomplete = speakingPage('partial')
  const base = { packageFile: learnerArtifact, tool: 'lesson_study' }
  await execute({ ...base, host: incomplete.host })
  const state = incomplete.saved()
  assert.equal(state.phase, 'recording')
  const ready = speakingPage('confirmed')
  const preview = await execute({ packageFile: learnerArtifact, tool: 'lesson_exercise', host: ready.host })
  assert.equal(preview.result.status, 'recording_ready')
  assert.deepEqual(preview.result.missing_recordings, [])
  const changed = await execute({ ...base, host: ready.host, resume: { state: { ...state, url: 'different' } } })
  assert.equal(changed.result.status, 'needs_review')
  assert.equal(ready.clicks(), 0)
  const swapped = await execute({ ...base, resume: { state }, host: cmd => {
    const result = ready.host(cmd)
    if (cmd.op === 'document.query' && cmd.args.selector.includes('.audio-replay')) result.nodes[0].text = 'new sentence'
    return result
  } })
  assert.equal(swapped.result.status, 'needs_review')
  assert.match(swapped.result.message, /题目与上次不一致/)
  assert.equal(ready.clicks(), 0)
  const same = await execute({ ...base, host: ready.host, resume: { state } })
  assert.equal(same.result.status, 'completed', same.result.message)
  assert.equal(ready.clicks(), 2)
})

test('提交小结出现时允许原确认框短暂退场，不再次确定或提交', async () => {
  for (const sticky of [false, true]) {
    let waits = 0
    let advanced = false
    const node = (text, cls, tag = 'div') => ({ tag, text, visible: true, attributes: { class: cls, title: text } })
    const { result } = await execute({ packageFile: learnerArtifact, tool: 'lesson_study', host: ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'browser.wait') { waits++; return { ok: true } }
      if (op === 'workflow.checkpoint') return { ok: true }
      if (op === 'document.click') {
        assert.equal(args.selector, '.pc-header-tasks-row .pc-task[title="Exercise 2"]')
        assert.equal(advanced, false)
        assert.ok(waits >= 2 && !sticky)
        advanced = true
        return { ok: true }
      }
      assert.equal(op, 'document.query')
      if (args.selector.includes('pc-slider-menu-node')) return { ok: true, nodes: learningMenu(advanced).slice(0, 3) }
      if (args.selector.includes('pc-header-tasks-row')) return { ok: true, nodes: [1, 2].map(i =>
        node('Exercise ' + i, 'pc-task' + (i === (advanced ? 2 : 1) ? ' pc-header-task-activity' : ''))) }
      return { ok: true, nodes: [
        lessonNodes[0], node('While you listen', 'pc-tab-view-container'), node('While you listen', 'pc-header-tab-activity'),
        node('提交时间：12-16 04:33:44', 'course-page-tip-time'), node('继续学习', 'btn', 'a'),
        ...(sticky || waits < 2 ? [node('!本单元仅记录第一次作答的得分，确定提交吗？取 消确 定', 'ant-modal-content'),
          node('确 定', 'system-info-cloud-ok-button', 'button')] : []),
      ] }
    } })
    assert.equal(result.status, sticky ? 'needs_review' : 'completed', result.message)
    assert.equal(advanced, !sticky)
    if (sticky) assert.equal(waits, 3)
  }
})

test('最后一组已有提交回执时只等目录更新，避免重复作答', async () => {
  let polls = 0
  const node = (text, cls, tag = 'div') => ({ tag, text, visible: true, attributes: { class: cls } })
  const { result, calls } = await execute({ packageFile: learnerArtifact, tool: 'lesson_study', host: ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'browser.wait') return { ok: true }
    assert.equal(op, 'document.query')
    if (args.selector.includes('pc-slider-menu-status-circle-clearfix')) {
      if (!args.selector.includes('pc-slider-menu-node')) polls++
      return { ok: true, nodes: [
        { index: 1, ...node(lessonTitle, 'pc-break-crumb-text') },
        { index: 2, ...node(lessonTitle, 'pc-slider-menu-node') },
        { index: 3, ...node('', 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-' + (polls >= 2 ? 'all' : 'half')) },
      ] }
    }
    if (args.selector === '.pc-header-tasks-row .pc-task[title]') {
      return { ok: true, nodes: [node('Exercise 3', 'pc-task pc-header-task-activity')] }
    }
    return { ok: true, nodes: [
      lessonNodes[0], node('After you listen', 'pc-tab-view-container'), node('After you listen', 'pc-header-tab-activity'),
      node('提交时间：12-15 08:15:49', 'course-page-tip-time'), node('继续学习', 'btn', 'a'),
    ] }
  } })
  assert.equal(result.status, 'completed', result.message)
  assert.equal(polls, 2)
  assert.equal(calls.filter(call => call.op === 'browser.wait').length, 2)
})

test('阅读课在学习提示后已有网站回执时，直接完成且不轮询播放器', async () => {
  let mark = false
  const item = (index, tag, text, cls) => ({ index, tag, text, visible: true, attributes: { class: cls } })
  const { result, calls } = await execute({ packageFile: learnerArtifact, tool: 'lesson_study', host: ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'browser.wait') return { ok: true }
    if (op === 'document.click') {
      assert.match(args.selector, /system-info-cloud-ok-button/)
      mark = true
      return { ok: true }
    }
    assert.equal(op, 'document.query')
    const crumb = item(1, 'span', lessonTitle, 'pc-break-crumb-text')
    if (args.selector.includes('pc-slider-menu-node')) return { ok: true, nodes: [
      crumb, item(2, 'div', lessonTitle, 'pc-slider-menu-node'),
      item(3, 'span', '', `pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-${mark ? 'all' : 'half'}`),
    ] }
    return { ok: true, nodes: mark ? [crumb] : [
      crumb, item(2, 'div', '!本单元学习时间：无限制 是否必修：非必修 我知道了', 'ant-modal-content'),
      item(3, 'button', '我知道了', 'system-info-cloud-ok-button'),
    ] }
  } })
  assert.equal(result.status, 'completed')
  assert.equal(calls.filter(call => call.op === 'document.query' && !call.args.selector.includes('ant-zoom-leave')).length, 4)
  assert.equal(calls.filter(call => call.args.selector?.includes('ant-zoom-leave')).length, 1)
  assert(!calls.some(call => call.op.startsWith('media.') || call.op === 'model.generate'))
})

test('后台停在退出动画时只忽略已核对的无限时提示，不重复点击', async () => {
  const notice = { tag: 'div', visible: true, text: '!本单元学习时间：无限制 是否必修：非必修 我知道了', attributes: { class: 'ant-modal-content' } }
  const { result, calls } = await execute({ packageFile: learnerArtifact, tool: 'lesson_play', host: ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'media.read') return { ok: true, paused: false, duration: 20, current: 3 }
    assert.equal(op, 'document.query')
    if (args.selector.includes('ant-zoom-leave')) return { ok: true, nodes: [notice] }
    return { ok: true, nodes: [...lessonNodes, notice,
      { tag: 'button', visible: true, text: '我知道了', attributes: { class: 'system-info-cloud-ok-button' } }] }
  } })
  assert.equal(result.status, 'playing')
  assert(!calls.some(call => call.op === 'document.click'))
})

test('切题后两个无限时提示均已关闭才继续，仍有活动提示时不播放', async () => {
  const modal = {tag:'div', visible:true, text:'!本单元学习时间：无限制 是否必修：非必修 我知道了', attributes:{class:'ant-modal-content'}}
  const button = {tag:'button', visible:true, text:'我知道了', attributes:{class:'system-info-cloud-ok-button'}}
  for (const count of [1,2]) {
    const {result, calls} = await execute({packageFile: learnerArtifact, tool:'lesson_play', host:({op,args}) => {
      if (op === 'document.list') return {ok:true, documents:[lessonDocument]}
      if (op === 'media.read') return {ok:true, paused:false, duration:20, current:3}
      assert.equal(op,'document.query')
      return {ok:true, nodes:args.selector.includes('ant-zoom-leave')
        ? Array(count).fill(modal) : [...lessonNodes, modal, button, modal, button]}
    }})
    assert.equal(result.status, count === 2 ? 'playing' : 'notice_required')
    assert(!calls.some(call => call.op === 'document.click'))
  }
})

test('带题目导航的练习不调用播放或点击工具', async () => {
  const { result, calls } = await execute({
    packageFile: learnerArtifact, tool: 'lesson_play', documents: [lessonDocument],
    query: () => ({ ok: true, nodes: [
      lessonNodes[0], { tag: 'a', visible: true, text: '下一题', attributes: { class: 'btn' } },
    ] }),
  })
  assert.equal(result.status, 'exercise')
  assert.deepEqual(calls.map(call => call.op), ['document.list', 'document.query'])
})

test('Viewing China 的视频必须播完，才可答题和续课', async () => {
  const unit = 'A break for fun'
  const label = 'Viewing China'
  const title = `${unit} / ${label}`
  const after = 'Viewing world cultures'
  const item = (index, tag, text, cls, extra = {}) => ({ index, tag, text, visible: true, attributes: { class: cls }, ...extra })
  const submit = item(8, 'a', '提交', 'btn')
  const reading = [
    item(4, 'div', '', 'question-common-abs-reply'),
    item(5, 'div', '1 Which option fits the video?', 'ques-title'),
  ]
  for (const finishes of [false, true]) {
    let ended = false, playing = false, selected = false, submitted = false, videoVisible = true
    const page = [
      item(1, 'span', 'Book', 'pc-break-crumb-text'),
      item(2, 'span', unit, 'pc-break-crumb-text'),
      item(3, 'span', label, 'pc-break-crumb-text'),
      item(4, 'div', label, 'pc-slider-menu-micro pc-menu-activity'),
      item(5, 'video', '', '', { attributes: { id: 'viewing-video', src: 'https://ucontent.cdn.unipus.cn/course/tea.mp4#duration=199' } }),
      ...Array.from({ length: 11 }, (_, index) => item(index + 9, 'audio', '', '')),
      submit,
    ]
    const host = ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') {
        if (args.selector.includes('pc-slider-menu-node')) return { ok: true, nodes: [
          ...page.slice(0, 3),
          item(4, 'span', unit, 'unit-label-item'),
          item(5, 'div', label, 'pc-slider-menu-micro pc-menu-activity'),
          item(6, 'span', '', `pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-${submitted ? 'all' : 'half'}`),
          item(7, 'div', after, 'pc-slider-menu-micro'),
          item(8, 'span', '', 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-half'),
        ] }
        if (args.selector.includes('question-common-abs-reply')) {
          assert(ended, '题组应在视频结束后读取')
          return { ok: true, nodes: [...reading, item(6, 'div', 'A Answer', `option isNotReview${selected ? ' selected' : ''}`), submit] }
        }
        return { ok: true, nodes: page.map(node => node.tag === 'video' ? { ...node, visible: videoVisible } : node) }
      }
      if (op === 'workflow.checkpoint' || op === 'browser.wait') return { ok: true }
      if (op === 'media.transcribe') {
        assert(ended, '只转写已播完的视频')
        assert.deepEqual(args.sources, ['https://ucontent.cdn.unipus.cn/course/tea.mp4'])
        assert(args.selector.includes('video'))
        return { ok: true, transcripts: ['Tea originated in China.'] }
      }
      if (op.startsWith('media.')) assert.equal(args.selector, '#viewing-video')
      if (op === 'media.read') return { ok: true, ended, paused: !playing, current: ended ? 199 : 0, duration: 199 }
      if (op === 'media.play') { playing = true; return { ok: true } }
      if (op === 'media.wait') {
        ended = finishes
        playing = false
        return { ok: true, paused: true, ended, current: finishes ? 199 : 5, duration: 199 }
      }
      if (op === 'model.generate') {
        assert(ended)
        assert.match(args.prompt, /Tea originated in China/)
        return { ok: true, text: '["A"]' }
      }
      if (op === 'document.edit') { assert(ended); selected = true; return { ok: true } }
      if (op === 'document.click' && args.effect === 'submit') {
        assert(ended && selected)
        submitted = true
        return { ok: true }
      }
      if (op === 'document.click') { assert(submitted); return { ok: false } }
      assert.fail(op)
    }
    const base = { packageFile: learnerArtifact, host }
    videoVisible = false
    const before = await execute({ ...base, tool: 'lesson_exercise', args: { expected_lesson: title } })
    assert.equal(before.result.status, 'video_required')
    videoVisible = true
    const early = await execute({ ...base, tool: 'lesson_answer', args: { expected_lesson: title, group: 'stale', answers: [{ number: 1, label: 'A' }], advance: true } })
    assert.equal(early.result.status, 'video_required')
    assert(!early.calls.some(call => call.op === 'document.edit' || call.op === 'document.click'))
    const result = await execute({ ...base, tool: 'lesson_study' })
    if (!finishes) {
      assert.equal(result.result.status, 'paused')
      assert(!result.calls.some(call => call.op === 'model.generate' || call.op === 'document.edit' || call.op === 'document.click'))
    } else {
      const calls = result.calls
      const videoEnd = calls.findIndex(call => call.op === 'media.wait')
      const answer = calls.findIndex(call => call.op === 'document.edit')
      const submit = calls.findIndex(call => call.op === 'document.click' && call.args.effect === 'submit')
      const next = calls.findIndex(call => call.op === 'document.click' && call.args.selector.includes('pc-slider-menu-node'))
      assert(videoEnd >= 0 && videoEnd < answer && answer < submit && submit < next)
    }
  }
})

test('练习按当前材料组关联题干和选项，保留材料裁剪标记', async () => {
  const row = (index, css, text, extra = {}) => ({ index, attributes: { class: css }, text, visible: true, ...extra })
  const { result, calls } = await execute({
    packageFile: learnerArtifact, tool: 'lesson_exercise', documents: [lessonDocument],
    args: { expected_lesson: lessonTitle, include_material: true },
    query: args => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply') ? [
      row(1, 'question-common-abs-material', '阅读材料', { textTruncated: true }),
      row(2, 'question-common-abs-reply', '题干和选项'),
      row(3, 'ques-title', '7 Which option matches?'),
      row(4, 'option isNotReview', 'AFirst choice'),
      row(5, 'option isNotReview', 'BSecond choice'),
      row(6, 'question-common-abs-reply', '其他题目', { visible: false }),
    ] : [lessonNodes[0], row(1, 'btn', '下一题', { tag: 'a' })] }),
  })
  assert.deepEqual(result.questions, [{
    number: 7, stem: '7 Which option matches?', options: [
      { label: 'A', text: 'First choice', selected: false }, { label: 'B', text: 'Second choice', selected: false },
    ],
  }])
  assert.equal(result.material_truncated, true)
  assert(!calls.some(call => call.op === 'document.click'))
})

test('答案绑定题组，复核未通过前不能推进题组', async () => {
  const baseNodes = [{ ...lessonNodes[0], index: 1 }, {
    index: 2, tag: 'a', visible: true, text: '下一题', attributes: { class: 'btn' },
  }]
  const exerciseNodes = [
    { index: 3, visible: true, attributes: { class: 'question-common-abs-reply' } },
    { index: 4, visible: true, text: '1 Example?', attributes: { class: 'ques-title' } },
    { index: 5, visible: true, text: 'AOption', attributes: { class: 'option isNotReview' } },
    baseNodes[1],
  ]
  const query = args => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply') ? exerciseNodes : baseNodes })
  const read = await execute({ packageFile: learnerArtifact, tool: 'lesson_exercise', documents: [lessonDocument], query })
  const args = { expected_lesson: lessonTitle, group: 'stale', answers: [{ number: 1, label: 'A' }], advance: true }
  const stale = await execute({ packageFile: learnerArtifact, tool: 'lesson_answer', documents: [lessonDocument], query, args })
  assert.equal(stale.result.status, 'group_changed')
  assert(!stale.calls.some(call => ['document.click', 'document.edit'].includes(call.op)))
  const mismatch = await execute({
    packageFile: learnerArtifact, tool: 'lesson_answer', args: { ...args, group: read.result.group },
    host: ({ op, args: input }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') return query(input)
      assert.equal(op, 'document.edit')
      assert.deepEqual(input.edits, [{ action: 'click', selector: '.question-common-abs-reply .option', nth: 1 }])
      return { ok: true }
    },
  })
  assert.equal(mismatch.result.status, 'selection_mismatch')
  assert.equal(mismatch.calls.filter(call => call.op === 'document.edit').length, 1)
  assert(!mismatch.calls.some(call => call.op === 'document.click'))
})

test('正常提交提示只确认一次，并用网站课时标记判定完成', async () => {
  const footer = { index: 8, tag: 'a', visible: true, text: '提 交', attributes: { class: 'btn' } }
  const questionNodes = [
    { index: 3, visible: true, attributes: { class: 'question-common-abs-reply' } },
    { index: 4, visible: true, text: '1 Example?', attributes: { class: 'ques-title' } },
    { index: 5, visible: true, text: 'AOption', attributes: { class: 'option selected isNotReview' } },
    footer,
  ]
  const read = await execute({
    packageFile: learnerArtifact, tool: 'lesson_exercise', documents: [lessonDocument],
    query: args => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply') ? questionNodes : [lessonNodes[0], footer] }),
  })
  let phase = 0
  const { result, calls } = await execute({
    packageFile: learnerArtifact, tool: 'lesson_answer',
    args: { expected_lesson: lessonTitle, group: read.result.group, answers: [{ number: 1, label: 'A' }], advance: true },
    host: ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'browser.wait') return { ok: true }
      if (op === 'document.query') {
        if (args.selector.includes('question-common-abs-reply')) return { ok: true, nodes: questionNodes }
        if (args.selector.includes('pc-slider-menu-node')) return { ok: true, nodes: learningMenu(phase === 2) }
        return { ok: true, nodes: phase === 1 ? [lessonNodes[0], footer, {
          visible: true, text: '!本单元仅记录第一次作答的得分，确定提交吗？取 消确 定',
          attributes: { class: 'ant-modal-content' },
        }, {
          visible: true, tag: 'button', text: '确 定', attributes: { class: 'system-info-cloud-ok-button' },
        }] : [lessonNodes[0], footer] }
      }
      assert.equal(op, 'document.click')
      if (phase === 0) assert.match(args.selector, /question-common-course-page/)
      else assert.match(args.selector, /system-info-cloud-ok-button/)
      assert.equal(args.effect, 'submit')
      phase++
      return { ok: true }
    },
  })
  assert.equal(result.status, 'completed')
  assert.equal(result.progress, '已完成')
  assert.equal(calls.filter(call => call.op === 'document.click').length, 2)
})

test('听力多选按题目要求转写正文，保留正确选项并取消多余选项', async () => {
  const selected = new Set(['A', 'B'])
  const node = (index, cls, text, tag = 'div') => ({ index, tag, attributes: { class: cls }, text, visible: true })
  const submit = node(9, 'btn', '提交', 'a')
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'document.query') {
      if (!args.selector.includes('question-common-abs-reply')) return { ok: true, nodes: [lessonNodes[0], submit] }
      assert.match(args.selector, /:not\(\.word-audio audio\)/)
      return { ok: true, nodes: [
        node(1, 'layout-direction-container', 'Choose all questions asked.'),
        { index: 2, tag: 'audio', attributes: { src: 'https://ucontent.cdn.unipus.cn/examples/interview.mp3' } },
        node(3, 'question-common-abs-reply', ''), node(4, 'multipleChoice', ''), node(5, 'ques-title', 'The questions:'),
        ...['A','B','C'].map((label, i) => node(6 + i, 'option isNotReview' + (selected.has(label) ? ' selected' : ''), label + ' Question ' + i)), submit,
      ] }
    }
    if (op === 'media.transcribe') return { ok: true, transcripts: ['First and last.'] }
    if (op === 'model.generate') {
      assert.match(args.prompt, /Choose all questions asked/)
      return { ok: true, text: '[["A","C"]]' }
    }
    if (op === 'document.edit') {
      assert.deepEqual(args.edits.map(edit => edit.nth), [2, 3])
      selected.delete('B')
      selected.add('C')
      return { ok: true }
    }
    assert.fail(op)
  }
  const base = { packageFile: learnerArtifact, host }
  const read = await execute({ ...base, tool: 'lesson_exercise' })
  assert.equal(read.result.questions[0].multiple, true)
  const args = { expected_lesson: lessonTitle, group: read.result.group }
  const suggested = await execute({ ...base, tool: 'lesson_suggest', args })
  assert.deepEqual(suggested.result.answers[0].selected, ['A', 'C'])
  for (const labels of [['A', 'A'], ['B', 'D'], ['A', 'C']]) {
    const result = await execute({ ...base, tool: 'lesson_answer', args: { ...args, answers: [{ number: 1, labels }] } })
    assert.equal(result.result.status, labels[1] === 'C' ? 'selected_answers' : 'invalid_answers')
  }
})

test('听力材料与题干音频都关联到当前题组，缺少转写时不请求模型', async () => {
  const ready = [{ ...lessonNodes[0], index: 1 }, {
    index: 2, tag: 'a', visible: true, text: '下一题', attributes: { class: 'btn' },
  }]
  const media = (index, title) => ({ index, tag: 'audio', visible: false, attributes: { title } })
  const rows = [
    media(3, 'http://ucampus.cdn.unipus.cn/examples/material.mp3#duration=1'),
    { index: 4, visible: true, attributes: { class: 'question-common-abs-reply' } },
    { index: 5, visible: true, text: '1', attributes: { class: 'ques-title' } },
    media(6, 'https://ucontent.cdn.unipus.cn/examples/question:+1.mp3#duration=2'),
    { index: 7, visible: true, text: 'AOption', attributes: { class: 'option isNotReview' } },
  ]
  const query = args => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply') ? rows : ready })
  const read = await execute({ packageFile: learnerArtifact, documents: [lessonDocument], tool: 'lesson_exercise', query })
  assert.deepEqual(read.result.audio, [
    'https://ucampus.cdn.unipus.cn/examples/material.mp3',
    'https://ucontent.cdn.unipus.cn/examples/question:+1.mp3',
  ])
  const courseSource = 'https://course.media.unipus.cn/edx/course-v2:Unipus+vls+2024/resource/audio/sample_96k.mp3'
  const changed = async source => execute({ packageFile: learnerArtifact, documents: [lessonDocument], tool: 'lesson_exercise',
    query: args => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply')
      ? [{ ...media(3), attributes: { src: source + '#duration=112&name=Listen%20to%20China.mp3' } }, ...rows.slice(1)] : ready }) })
  assert.deepEqual((await changed(courseSource)).result.audio, [courseSource, read.result.audio[1]])
  assert.deepEqual((await changed(courseSource.replace('.cn/', '.cn.example/'))).result.audio, [read.result.audio[1]])
  const suggest = await execute({
    packageFile: learnerArtifact, documents: [lessonDocument], tool: 'lesson_suggest', query,
    args: { expected_lesson: lessonTitle, group: read.result.group },
  })
  assert.equal(suggest.result.status, 'material_required')
  assert(!suggest.calls.some(call => call.op === 'model.generate'))
  const converted = await execute({
    packageFile: learnerArtifact, tool: 'lesson_suggest', args: { expected_lesson: lessonTitle, group: read.result.group },
    host: ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') return query(args)
      if (op === 'media.transcribe') {
        assert.deepEqual(args.sources, read.result.audio)
        assert.equal(args.language, 'en')
        return { ok: true, transcripts: ['The material.', 'The spoken question.'] }
      }
      assert.equal(op, 'model.generate')
      assert.equal(JSON.parse(args.prompt).transcript, '页面音频 1\nThe material.\n\n页面音频 2\nThe spoken question.')
      return { ok: true, text: '["A"]' }
    },
  })
  assert.equal(converted.result.status, 'suggested')
  assert.equal(converted.calls.filter(call => call.op === 'media.transcribe').length, 1)
})

test('提交后即使页面自动切到下一课时，也需要网站确认上一课时完成', async () => {
  const submit = { index: 4, tag: 'a', visible: true, text: '提交', attributes: { class: 'btn' } }
  const questions = [
    { index: 1, visible: true, attributes: { class: 'question-common-abs-reply' } },
    { index: 2, visible: true, text: '1 Which one?', attributes: { class: 'ques-title' } },
    { index: 3, visible: true, text: 'A Answer', attributes: { class: 'option isNotReview selected' } },
    submit,
  ]
  for (const confirmed of [false, true]) {
    let moved = false
    const host = ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') {
        if (args.selector.includes('pc-slider-menu-node')) {
          const nodes = learningMenu(confirmed)
          nodes[0].text = secondLesson
          return { ok: true, nodes }
        }
        if (args.selector.includes('question-common-abs-reply')) return { ok: true, nodes: questions }
        return { ok: true, nodes: [{ ...lessonNodes[0], text: moved ? secondLesson : lessonTitle }, submit] }
      }
      if (op === 'browser.wait') return { ok: true }
      assert.equal(op, 'document.click')
      assert.equal(args.effect, 'submit')
      moved = true
      return { ok: true }
    }
    const base = { packageFile: learnerArtifact, host }
    const read = await execute({ ...base, tool: 'lesson_exercise' })
    const result = await execute({ ...base, tool: 'lesson_answer',
      args: { group: read.result.group, expected_lesson: lessonTitle, answers: [{ number: 1, label: 'A' }], advance: true },
    })
    assert.equal(result.result.status, confirmed ? 'advanced' : 'awaiting_receipt')
    assert.equal(result.result.progress, confirmed ? '已完成' : '未完成')
    assert.equal(result.calls.filter(call => call.op === 'document.click').length, 1)
  }
})

test('整本教程暂停后自动续课，转写听力并等待网站确认提交', async () => {
  let current = lessonTitle, firstDone = false, lastDone = false, paused = true, checkpoint, selected = false
  const source = 'https://ucampus.cdn.unipus.cn/examples/lesson.mp3'
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'document.query') {
      if (!args.selector.includes('pc-slider-menu-node')) {
        if (current === lessonTitle) return { ok: true, nodes: lessonNodes }
        const submit = { index: 6, tag: 'a', visible: true, text: '提交', attributes: { class: 'btn' } }
        const nodes = args.selector.includes('question-common-abs-reply') ? [
          { index: 1, tag: 'audio', attributes: { src: source } },
          { index: 2, visible: true, attributes: { class: 'question-common-abs-reply' } },
          { index: 3, visible: true, text: '1 What did the speaker say?', attributes: { class: 'ques-title' } },
          { index: 4, visible: true, text: 'A Answer', attributes: { class: `option isNotReview ${selected ? 'selected' : ''}` } },
          submit,
        ] : [{ tag: 'span', text: current, visible: true }, submit]
        return { ok: true, nodes }
      }
      const nodes = learningMenu(firstDone)
      nodes[0].text = current
      if (lastDone) nodes.at(-1).attributes.class = 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-all'
      return { ok: true, nodes }
    }
    if (op === 'workflow.checkpoint') { checkpoint = args.state; return { ok: true } }
    if (op === 'document.click') {
      if (args.effect === 'submit') {
        assert(selected)
        assert.equal(checkpoint.phase, 'advance')
        lastDone = true
      } else {
        assert.equal(args.nth, 3)
        assert(firstDone)
        current = thirdLesson
      }
      return { ok: true }
    }
    if (op === 'media.transcribe') { assert.deepEqual(args.sources, [source]); return { ok: true, transcripts: ['The spoken answer.'] } }
    if (op === 'model.generate') { assert.match(JSON.parse(args.prompt).transcript, /The spoken answer/); return { ok: true, text: '["A"]' } }
    if (op === 'document.edit') { selected = true; return { ok: true } }
    if (op === 'browser.wait') return { ok: true }
    if (op === 'media.read') return { ok: true, current: 15, duration: 30, paused: false }
    assert.equal(op, 'media.wait')
    if (paused) return { ok: true, current: 19, duration: 30, paused: true, event: 'pause' }
    firstDone = true
    return { ok: true, current: 30, duration: 30, ended: true, event: 'ended' }
  }
  const run = resume => execute({ packageFile: learnerArtifact, tool: 'lesson_study', resume, host })
  const interrupted = await run()
  assert.equal(interrupted.result.status, 'paused')
  assert.equal(checkpoint.phase, 'media')
  assert(!interrupted.calls.some(call => call.op === 'document.click'))
  paused = false
  const finished = await run({ state: checkpoint })
  assert.equal(finished.result.status, 'completed')
  assert.equal(finished.result.lessons, 3)
  assert.equal(finished.result.workflowPending, false)
  assert.equal(finished.calls.filter(call => call.op === 'document.click').length, 2)
  assert.equal(finished.calls.filter(call => call.op === 'media.transcribe').length, 1)
})

test('整本暂留空作品题，继续同课时任务和下一课时，恢复不回跳、不虚报完成', async () => {
  const next = '课时15：Listening to China'
  const placeholder = '输入文字作答或进行备注…'
  let saved, active = 0, lesson = 0, done = false, attached = false, draft = false, optional = false, receipt = false
  const clicks = []
  const node = (text, cls, tag = 'div', attrs = {}) => ({ tag, text, visible: true, selector: '.tab', attributes: { class: cls, ...attrs } })
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'workflow.checkpoint') { saved = structuredClone(args.state); return { ok: true } }
    if (op === 'browser.wait') return { ok: true }
    if (op === 'document.click') {
      assert.equal(args.effect, undefined)
      if (args.selector === '.tab') { active++; clicks.push('task') }
      else { assert.equal(args.nth, 2); lesson++; clicks.push('lesson') }
      return { ok: true }
    }
    assert.equal(op, 'document.query')
    const q = args.selector
    const result = nodes => ({ ok: true, nodes: nodes.map((n, i) => ({ ...n, index: i + 1 })) })
    const crumb = node(lesson ? next : lessonTitle, 'pc-break-crumb-text')
    const marker = all => node('', 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-' + (all ? 'all' : 'half'))
    if (q.includes('pc-slider-menu-node')) return result([crumb, node(lessonTitle, 'pc-slider-menu-node'), marker(done),
      node(next, 'pc-slider-menu-node'), marker(lesson > 0)])
    if (q.includes('media-list:empty')) return result([
      ...(attached ? [node('draft.pdf', 'media-wrap'), node('', 'media-status-done')] : [node('', 'media-list')]),
      node('', 'ant-input', 'textarea', { placeholder })])
    if (q.includes('pc-header-tasks-row')) return result(['Discussion', 'Presentation'].map((name, i) =>
      node(name, 'pc-task' + (i === active ? ' pc-header-task-activity' : ''))))
    if (q.includes('sortable-list-wrapper') || q.includes('.question-wrap>div:only-child')) return result([])
    if (q.includes('question-common-abs-reply')) return result([
      node(optional ? 'You may upload a file.' : active ? 'Upload your work.' : 'Record your conversation and upload it.', 'layout-direction-container'),
      node('', 'question-common-abs-reply'), { ...node('', 'ant-input', 'textarea', { placeholder }), hasValue: draft },
      node('提交', 'btn', 'a')])
    return result([crumb, node('Present ideas', 'pc-tab-view-container pc-header-tab-activity'),
      ...(receipt && active ? [node('提交时间：12-16 10:00', 'course-page-tip-time'), node('继续学习', 'btn', 'a')]
        : [node('提交', 'btn', 'a')])])
  }
  const run = async (args = { skip_uploads: true }, state) => (await execute({ packageFile: learnerArtifact, tool: 'lesson_study',
    host, args, resume: state ? { state } : undefined })).result
  assert.equal((await run({})).status, 'needs_review')
  draft = true
  assert.equal((await run()).status, 'needs_review')
  draft = false
  attached = true
  assert.equal((await run()).upload.state, 'uploaded')
  attached = false
  optional = true
  assert.equal((await run()).status, 'needs_review')
  optional = false
  assert.deepEqual(clicks, [])
  const result = await run()
  assert.equal(result.status, 'desktop_complete', result.message)
  assert.equal(result.upload_tasks, 2)
  assert.deepEqual(result.upload_lessons, [lessonTitle])
  assert.equal(result.remaining, 1)
  assert.deepEqual(clicks, ['task', 'lesson'])
  assert.equal((await run({ skip_uploads: true }, saved)).status, 'desktop_complete')
  assert.deepEqual(clicks, ['task', 'lesson'])
  done = true
  assert.equal((await run({ skip_uploads: true }, saved)).status, 'completed')
  done = false
  active = lesson = 0
  receipt = true
  const last = await run()
  assert.equal(last.status, 'desktop_complete', last.message)
  assert.equal(last.upload_tasks, 1)
  assert.equal(last.remaining, 1)
  assert.deepEqual(clicks, ['task', 'lesson', 'task', 'lesson'])
})

test('经授权逐项暂留缺少录音的调查、总结和展示，恢复时不重做且不计为已完成', async () => {
  const title = '课时14：Life moments / Group discussion'
  const sections = ['Get ideas', 'Discuss and organize ideas', 'Present ideas']
  let sports = false, filled = false
  const directions = ['Conduct the survey among your classmates or schoolmates. Upload your recordings.',
    'Summarize your findings from the survey. Create a radio program with survey results with relevant recordings.',
    'Present your program to the class. Play your recordings. Refer to the checklist.']
  let pos = 0, saved, done = false
  const node = (text, cls, tag = 'div', attrs = {}) => ({ tag, text, visible: true, selector: '.tab', attributes: { class: cls, ...attrs } })
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'workflow.checkpoint') { saved = structuredClone(args.state); return { ok: true } }
    if (op === 'browser.wait') return { ok: true }
    if (op === 'document.click') {
      assert.equal(args.selector, ['.tab', '.pc-tab-view-container[title="Present ideas"]'][pos])
      pos++
      return { ok: true }
    }
    assert.equal(op, 'document.query')
    const query = args.selector
    const crumb = node(title, 'pc-break-crumb-text')
    const result = nodes => ({ ok: true, nodes: nodes.map((n, i) => ({ ...n, index: i + 1 })) })
    if (query.includes('pc-slider-menu-node')) return result([crumb, node(title, 'pc-slider-menu-node'),
      node('', 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-' + (done ? 'all' : 'half'))])
    if (query.includes('media-list:empty')) return result([node('', 'media-list'), node('', 'ant-input', 'textarea', { placeholder: '输入文字作答或进行备注…' })])
    if (query.includes('sortable-list-wrapper') || query.includes('.question-wrap>div:only-child')) return result([])
    if (sports && pos < 2 && query.includes('question-common-abs-reply')) return result([
      node(directions[pos], 'layout-direction-container'), node('', 'question-common-abs-reply'),
      node(pos ? 'Your analysis:' : 'Your notes:', 'question-inputbox-header'),
      { ...node('', 'question-inputbox-input', 'textarea'), hasValue: filled },
    ])
    if (query.includes('question-common-abs-reply')) return result([node(directions[pos], 'layout-direction-container'),
      node('', 'question-common-abs-reply'), ...(pos
        ? [node('Checklist', 'ques-title'), node('A. Summarize the survey results.', 'option'), node('B. Play recordings.', 'option')]
        : [node('', 'ant-input', 'textarea', { placeholder: '输入文字作答或进行备注…' })])])
    if (query.includes('.pc-header-tasks-row')) return result((pos === 2 ? [sports ? 'Reporting on a sports survey' : 'Making a radio program on unusual experiences'] : ['Step 1', 'Step 2', 'Step 3'])
      .map((task, i) => node(task, 'pc-task' + (i === (pos + 1) % 3 ? ' pc-header-task-activity' : ''))))
    return result([crumb, ...sections.map((section, i) => node(section, 'pc-tab-view-container' +
      (i === (pos === 2 ? 2 : 1) ? ' pc-header-tab-activity' : ''), 'div', {title: section})), node('提交', 'btn', 'a')])
  }
  const run = (args, resume) => execute({ packageFile: learnerArtifact, tool: 'lesson_study', host, args, resume })
  const skip = { skip_surveys: true }
  assert.equal((await run({})).result.status, 'needs_review')
  assert.equal(pos, 0)
  const { result } = await run(skip)
  assert.equal(result.status, 'desktop_complete', result.message)
  assert.equal(result.survey_tasks, 3)
  assert.equal(result.app_only_tasks, undefined)
  assert.deepEqual(result.survey_lessons, [title])
  assert.equal(result.remaining, 1)
  assert.equal((await run(skip, { state: saved })).result.status, 'desktop_complete')
  assert.equal(pos, 2)
  done = true
  assert.equal((await run(skip, { state: saved })).result.status, 'completed')

  sports = true
  done = false
  pos = 0
  directions[0] = 'Choose four to five questions and ask as many students in your class as possible. Take notes on their answers.'
  directions[1] = 'Analyze your survey results. Use visual aids to help illustrate your survey results.'
  directions[2] = "Report your group's survey results to the class. Refer to the checklist."
  assert.equal((await run({})).result.status, 'needs_review')
  filled = true
  assert.equal((await run(skip)).result.status, 'needs_review')
  assert.equal(pos, 0)
  filled = false
  const sportsResult = (await run(skip)).result
  assert.equal(sportsResult.status, 'desktop_complete', sportsResult.message)
  assert.equal(sportsResult.survey_tasks, 3)
  assert.equal(sportsResult.remaining, 1)
  assert.equal(pos, 2)
})

test('讨论只为同课时的下一步携带已核对主题，控制上下文长度', async () => {
  const title = '课时14：Relax and explore / Group discussion'
  const section = 'Discussion and organize ideas'
  const node = (text, cls, tag = 'div') => ({ tag, text, visible: true, attributes: { class: cls, title: text } })
  const previous = { title, section, number: 1, group: 'abc', text: 'Chengdu ' + 'a'.repeat(800) }
  for (const change of [{}, { title: 'Other' }, { number: 2 }, { section: 'Get ideas' }]) {
    let prompt
    const host = ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'workflow.checkpoint') return { ok: true }
      if (op === 'model.generate') { prompt = JSON.parse(args.prompt); return { ok: false } }
      assert.equal(op, 'document.query')
      const rows = nodes => ({ ok: true, nodes: nodes.map((n, index) => ({ ...n, index: index + 1 })) })
      const crumb = node(title, 'pc-break-crumb-text')
      if (args.selector.includes('pc-slider-menu-node')) return rows([crumb, node(title, 'pc-slider-menu-node'),
        node('', 'pc-slider-menu-status-circle-clearfix pc-slider-menu-status-circle-half')])
      if (args.selector.includes('pc-header-tasks-row')) return rows([node('Step 1', 'pc-task'), node('Step 2', 'pc-task pc-header-task-activity')])
      if (args.selector.includes('question-common-abs-reply')) return rows([node('Introduce your city.', 'layout-direction-container'),
        node('', 'question-common-abs-reply'), node('Your notes:', 'question-inputbox-header'), node('', 'question-inputbox-input', 'textarea')])
      return rows([crumb, node(section, 'pc-tab-view-container pc-header-tab-activity'), node('提交', 'btn', 'a')])
    }
    const { result } = await execute({ packageFile: learnerArtifact, tool: 'lesson_study', host,
      resume: { state: { previousStep: { ...previous, ...change } } } })
    assert.ok(prompt, result.message)
    assert.equal(prompt.previous_step, Object.keys(change).length ? undefined : previous.text.slice(0, 600))
  }
})

test('作品题仅接收可作答文本框，绑定当前任务标题，备注框不作答', async () => {
  const base = { packageFile: learnerArtifact, tool: 'lesson_exercise', documents: [lessonDocument] }
  const node = (index, tag, cls, text, attrs = {}) => ({ index, tag, visible: true, text, attributes: { class: cls, ...attrs } })
  let files = []
  const read = (task, placeholder, options = {}, recording = false) => execute({ ...base, ...options, query: args => {
    assert.ok(Buffer.byteLength(args.selector) <= 512)
    if (args.selector.includes('media-list:empty')) return { ok: true, nodes: [
      ...(files.length ? files : [node(1, 'div', 'media-list', '')]), node(5, 'textarea', 'ant-input', '', { placeholder }),
    ] }
    if (args.selector.includes('sortable-list-wrapper')) return { ok: true, nodes: [] }
    if (args.selector.includes('question-common-abs-reply')) {
      return { ok: true, nodes: [node(0, 'div', 'layout-direction-container', recording ? 'Directions:Conduct a survey and upload your recordings.' : 'Directions:Upload your work.'),
        ...(recording ? [] : [node(1, 'div', 'question-common-abs-material', 'Ask follow-up questions.')]),
        node(2, 'div', 'question-common-abs-reply', ''), node(3, 'textarea', 'ant-input', '', { placeholder })] }
    }
    if (args.selector.includes('.pc-header-tasks-row')) return { ok: true, nodes: task
      ? [node(1, 'div', 'pc-task pc-header-task-activity', task, { title: task })] : [] }
    return { ok: true, nodes: [lessonNodes[0], node(2, 'a', 'btn', '提交')] }
  } })
  const label = '输入文字作答或进行备注…'
  const x = await read('An interview', label)
  assert.equal(x.result.questions[0].stem, 'An interview')
  const audio = await read('Step 2', label, {}, true)
  assert.equal(audio.result.questions[0].stem, 'Step 2')
  const request = await read('Step 2', label, { tool: 'lesson_suggest', args: {
    expected_lesson: lessonTitle, group: audio.result.group, apply: true,
  } }, true)
  assert.match(request.result.message, /上传录音/)
  assert.deepEqual(request.result.upload, { count: 0, state: 'empty', kind: 'recording', section: '', task: 'Step 2' })
  const summary = () => read('Step 2', label, { args: { metadata_only: true } }, true)
  files = [node(1, 'div', 'media-wrap', 'sample.mp3 10kb')]
  const pending = await summary()
  assert.equal(pending.result.upload.state, 'unverified')
  assert.equal(pending.result.group, audio.result.group)
  assert.equal(pending.result.questions, undefined)
  files.push(node(2, 'div', 'media-status-done', ''))
  const ready = await summary()
  assert.equal(ready.result.upload.state, 'uploaded')
  assert.equal(ready.result.upload.count, 1)
  assert.equal(ready.result.group, audio.result.group)
  const held = await read('Step 2', label, { tool: 'lesson_suggest', args: {
    expected_lesson: lessonTitle, group: audio.result.group, apply: true,
  } }, true)
  assert.match(held.result.message, /lesson_submit_work/)
  assert(!held.calls.some(c => ['model.generate', 'document.edit', 'document.click'].includes(c.op)))
  files.push(node(3, 'div', 'media-wrap', 'other.mp3 20kb'))
  assert.equal((await summary()).result.upload.state, 'unverified')
  files = []
  const scope = { expected_lesson: lessonTitle, group: x.result.group }
  const ask = await read('An interview', label, { tool: 'lesson_suggest', args: { ...scope, apply: true } })
  assert.equal(ask.result.status, 'action_required')
  assert(!ask.calls.some(c => ['model.generate', 'document.edit', 'document.click'].includes(c.op)))
  const over = await read('An interview', label, { tool: 'lesson_answer', args: { ...scope, answers: [{ number: 1, text: 'a'.repeat(501) }] } })
  assert.equal(over.result.status, 'invalid_answers')
  assert.notEqual(x.result.group, (await read('A speech', label)).result.group)
  assert.equal((await read('', label)).result.status, 'unavailable')
  assert.equal((await read('An interview', '添加备注')).result.status, 'unavailable')
})

test('街访判断题绑定每行人物图，图片缺失时也不按转写顺序猜答', async () => {
  let src = 'first.png'
  const query = ({ selector }) => {
    const n = (index, cls, text, tag = 'div') => ({ index, tag, visible: true, text, attributes: { class: cls } })
    if (!selector.includes('question-common-abs-reply')) return { ok: true, nodes: [lessonNodes[0], n(2, 'btn', '提交', 'a')] }
    assert.ok(selector.includes('img:not(.sequence-view img)'))
    return { ok: true, nodes: [
      n(1, 'layout-direction-container', 'Directions: Look at the people and read the statements.'),
      n(2, 'question-common-abs-reply', ''), n(3, 'ques-title', '1. He walks.'),
      ...(src ? [{ ...n(4, '', '', 'img'), attributes: { src } }] : []),
      n(5, 'option isNotReview', 'A. True'), n(6, 'option isNotReview', 'B. False'), n(7, 'btn', '提交', 'a'),
    ] }
  }
  const base = { packageFile: learnerArtifact, documents: [lessonDocument], query }
  const read = async () => (await execute({ ...base, tool: 'lesson_exercise' })).result
  const first = await read()
  assert.equal(first.image_required, true)
  src = 'second.png'
  assert.notEqual((await read()).group, first.group)
  src = ''
  const { group, image_required } = await read()
  assert.equal(image_required, true)
  const result = await execute({ ...base, tool: 'lesson_suggest', args: { expected_lesson: lessonTitle, group, apply: true } })
  assert.equal(result.result.status, 'material_required')
  assert(!result.calls.some(call => ['model.generate', 'document.click'].includes(call.op)))
})

test('从人物介绍摘记时只用原文，涉及图片或人物不匹配仍须核对', async () => {
  const direction = 'Directions:Read the introductions to Su Shi and Leonardo da Vinci, and write down the information that you think is important or interesting.'
  const read = async (text, name) => {
    const nodes = [
      ['div', 'layout-direction-container', text],
      ['div', 'question-common-abs-material', 'Su Shi was a poet. Leonardo da Vinci painted the Mona Lisa.'],
      ['img', '', ''], ['img', '', ''],
      ...['Su Shi', name].flatMap((n, i) => [
        ['div', 'question-common-abs-reply', ''], ['div', 'question-inputbox-header', (i + 1) + '. ' + n],
        ['textarea', 'question-inputbox-input', ''],
      ]),
    ].map(([tag, cls, text], i) => ({ tag, index: i + 1, visible: true, text, attributes: { class: cls } }))
    const read = await execute({ packageFile: learnerArtifact, tool: 'lesson_exercise', documents: [lessonDocument],
      query: args => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply') ? nodes
        : [lessonNodes[0], { tag: 'a', visible: true, text: '提交', attributes: { class: 'btn' } }] }) })
    assert.equal(read.result.question_count, 2, JSON.stringify(read.result))
    return read.result.image_required
  }
  assert.equal(await read(direction, 'Leonardo da Vinci'), undefined)
  assert.equal(await read(direction, 'Du Fu'), true)
  assert.equal(await read(direction.replace('Su Shi', 'the portraits of Su Shi'), 'Leonardo da Vinci'), true)
})

test('看图写作先取实际图片内容，文本复核通过后才允许推进', async () => {
  const footer = { index: 6, tag: 'a', visible: true, text: '下一题', attributes: { class: 'btn' } }
  const base = { packageFile: learnerArtifact, documents: [lessonDocument] }
  const prompt = { index: 1, tag: 'div', visible: true, text: 'Describe the picture.', attributes: { class: 'question-common-abs-material' } }
  const image = { index: 2, tag: 'img', visible: true, attributes: { src: 'https://ucampus.cdn.unipus.cn/sample.png' } }
  const reply = { index: 3, tag: 'div', visible: true, attributes: { class: 'question-common-abs-reply' } }
  const heading = { index: 4, tag: 'div', visible: true, text: '1', attributes: { class: 'question-inputbox-header' } }
  const field = { index: 5, tag: 'textarea', visible: true, attributes: { class: 'question-inputbox-input' } }
  const answer = 'The picture shows two people at a table.'
  const query = (args, filled = false, advanced = false) => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply')
    ? [{ ...prompt, text: advanced ? 'Translate the passage.' : prompt.text }, ...(advanced ? [] : [image]), reply, heading, { ...field, hasValue: filled }, footer]
    : [lessonNodes[0], footer] })
  const read = await execute({ ...base, tool: 'lesson_exercise', args: { include_material: true }, query })
  assert.equal(read.result.image_required, true)
  assert.deepEqual(read.result.questions, [{ number: 1, stem: '1', kind: 'text', filled: false, options: [] }])
  const scope = { expected_lesson: lessonTitle, group: read.result.group }
  const missing = await execute({ ...base, tool: 'lesson_suggest', args: scope, query })
  assert.equal(missing.result.status, 'material_required')
  assert(!missing.calls.some(call => call.op === 'model.generate'))
  for (const modelOutput of [JSON.stringify([answer]), JSON.stringify(answer), JSON.stringify({ text: answer })]) {
    const suggested = await execute({
      ...base, tool: 'lesson_suggest', args: { ...scope, image_context: 'Two people are at a table.' },
      host: ({ op, args }) => {
        if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
        if (op === 'document.query') return query(args)
        assert.equal(op, 'model.generate')
        assert.equal(JSON.parse(args.prompt).image, 'Two people are at a table.')
        assert.match(args.system, /中文原文.*翻译成英文/)
        return { ok: true, text: modelOutput }
      },
    })
    assert.deepEqual(suggested.result.answers, [{ number: 1, selected: [], text: answer }])
  }
  for (const matches of [false, true]) {
    let filled = false
    let advanced = false
    const answered = await execute({
      ...base, tool: 'lesson_answer', args: { ...scope, answers: [{ number: 1, text: answer }], advance: true },
      host: ({ op, args }) => {
        if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
        if (op === 'document.query') return query(args, filled, advanced)
        if (op === 'browser.wait') return { ok: true }
        if (op === 'document.edit') {
          assert.equal(args.edits.length, 1)
          assert.equal(args.edits[0].action, 'fill')
          assert.match(args.edits[0].selector, /textarea\.question-inputbox-input/)
          assert.equal(args.edits[0].text, answer)
          filled = true
          return { ok: true }
        }
        if (op === 'document.compare') {
          assert.equal(args.text, answer)
          assert.equal(filled, true)
          return { ok: true, matches }
        }
        assert.equal(op, 'document.click')
        assert.equal(matches, true)
        advanced = true
        return { ok: true }
      },
    })
    assert.equal(answered.result.status, matches ? 'advanced' : 'selection_mismatch')
    assert.equal(advanced, matches)
  }
})

test('选词填空支持普通选项，重复选项超过序号上限时使用网页定位器', async () => {
  const base = { packageFile: learnerArtifact, documents: [lessonDocument] }
  const locator = 'html:nth-of-type(1) > body:nth-of-type(1) > li:nth-of-type(101)'
  const hidden = Array.from({ length: 100 }, (_, i) => ({ index: i + 1, visible: false, attributes: { class: 'option' } }))
  const row = { index: 101, visible: true, attributes: { class: 'question-common-abs-reply' } }
  const wordBank = { index: 102, visible: true, attributes: { class: 'question-common-abs-banked-cloze' } }
  const stem = { index: 103, visible: true, text: '1 Select a match.', attributes: { class: 'ques-title' } }
  const footer = { index: 105, tag: 'a', visible: true, text: '下一题', attributes: { class: 'btn' } }
  let selected = false
  const query = args => {
    if (!args.selector.includes('question-common-abs-reply')) return { ok: true, nodes: [lessonNodes[0], footer] }
    const option = { index: 104, visible: true, text: 'A Example', selector: locator,
      attributes: { class: selected ? 'option selected' : 'option' } }
    const rows = [...hidden, row, wordBank, stem, option, footer]
    return { ok: true, nodes: rows.slice(args.offset, args.offset + args.limit), truncated: rows.length > args.offset + args.limit }
  }
  const read = await execute({ ...base, tool: 'lesson_exercise', query })
  const write = await execute({
    ...base, tool: 'lesson_answer', args: { expected_lesson: lessonTitle, group: read.result.group, answers: [{ number: 1, label: 'A' }] },
    host: ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') return query(args)
      assert.equal(op, 'document.edit')
      assert.deepEqual(args.edits, [{ action: 'click', selector: locator }])
      selected = true
      return { ok: true }
    },
  })
  assert.equal(write.result.status, 'selected_answers')
})

test('段落匹配按输入框读取题号，并拒绝段落字母之外的文本', async () => {
  const base = { packageFile: learnerArtifact, documents: [lessonDocument] }
  const footer = { index: 4, tag: 'a', visible: true, text: '下一题', attributes: { class: 'btn' } }
  const query = args => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply') ? [
    { index: 1, visible: true, attributes: { class: 'question-common-abs-reply' } },
    { index: 2, visible: true, text: '37 Find the matching paragraph.', attributes: { class: 'question-common-abs-textmatch' } },
    { index: 3, tag: 'input', visible: true, attributes: { class: 'textbox', type: 'text' } },
    footer,
  ] : [lessonNodes[0], footer] })
  const read = await execute({ ...base, tool: 'lesson_exercise', query })
  assert.deepEqual(read.result.questions.map(({ number, kind }) => ({ number, kind })), [{ number: 37, kind: 'match' }])
  const bad = await execute({ ...base, tool: 'lesson_answer', query,
    args: { expected_lesson: lessonTitle, group: read.result.group, answers: [{ number: 37, text: 'Paragraph A' }] } })
  assert.equal(bad.result.status, 'invalid_answers')
  assert(!bad.calls.some(call => call.op === 'document.edit'))
})

test('下拉题按实际菜单文字选择，复核时屏蔽菜单和已填写文字', async () => {
  let open = false, answer = '', duplicate = false
  const n = (tag, cls, text = '') => ({ tag, visible: true, text, attributes: { class: cls } })
  const button = n('a','btn','提交')
  const host = ({ op, args }) => {
    if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
    if (op === 'browser.wait') return { ok: true }
    if (op === 'document.click') {
      if (args.selector.endsWith('.user-answer')) open = true
      else { assert.ok(open); assert.equal(args.nth, 1); open = false; answer = 'Peru' }
      return { ok: true }
    }
    assert.equal(op, 'document.query')
    if (args.textLimit) assert.equal(args.limit, 1)
    const selected = answer || '点击选择'
    const raw = 'IndiaPeru' + selected + (open ? 'PeruIndia' : '')
    const row = n('div','question-common-abs-reply','Elvira lives in ' + raw + '.')
    const trigger = n('span', 'user-answer ant-dropdown-trigger' + (answer ? '' : ' empty') + (open ? ' ant-dropdown-open' : ''), selected)
    const nodes = args.selector.includes('li.select-option') ? [trigger,n('li','select-option','Peru'),n('li','select-option',duplicate ? 'Peru' : 'India')]
      : args.selector.includes('scoop-select-wrapper') ? [row,n('span','scoop-select-wrapper',raw),n('i','','India'),n('i','','Peru'),trigger]
      : args.selector.includes('sortable-list-question-no') ? []
      : args.selector.includes('question-common-abs-reply') ? [row,button] : [lessonNodes[0],button]
    return { ok: true, nodes: nodes.map((node,index) => ({ ...node,index:index+1 })) }
  }
  const base = { packageFile: learnerArtifact, host }
  const x = await execute({ ...base, tool: 'lesson_exercise', args: { include_material: true } })
  assert.equal(x.result.material, 'Elvira lives in (1) .')
  const fill = () => execute({ ...base, tool: 'lesson_answer', args: { group: x.result.group, expected_lesson: lessonTitle,
    answers: [{ number: 1, label: 'B' }] } })
  duplicate = true
  assert.equal((await fill()).result.status, 'selection_mismatch')
  assert.equal(answer, '')
  duplicate = open = false
  assert.equal((await fill()).result.status, 'selected_answers')
  assert.equal(answer, 'Peru')
})

test('视频摘要题忽略播放器计时变化，保留介绍、词汇和视频地址校验', async () => {
  const n = (index, text, cls, tag = 'div', extra = {}) =>
    ({ index, text, tag, visible: true, attributes: { class: cls, ...extra } })
  let loaded = 80, intro = 'Travel', source = 'first', prompt = ''
  const read = async () => (await execute({ packageFile: learnerArtifact, tool: 'lesson_exercise',
    args: { include_material: true }, documents: [lessonDocument], query: ({ selector }) => {
      if (selector === 'video') return { ok: true, current: 152, duration: 152, paused: true, ended: true }
      const player = 'Video Player is loading.Play VideoLoaded: ' + loaded + '%'
      if (selector.includes('video-material-wrapper')) return { ok: true, nodes: [
        n(1, player, 'question-video-player'), n(2, intro, 'video-introduction'),
        n(3, 'Words & tips: BaliYour browser does not support the audio element.', 'qc-abs-word-tips'),
        ...(prompt && selector.includes('> :not(.video-material-wrapper)') ? [n(4, prompt, 'text-material-wrapper')] : []),
      ] }
      if (selector.includes('question-common-abs-reply')) return { ok: true, nodes: [
        n(1, player + intro, 'question-common-abs-material'), n(2, '', 'question-common-abs-reply'),
        n(3, 'General idea', 'question-inputbox-header'), n(4, '', 'question-inputbox-input', 'textarea'),
        n(5, '提交', 'btn', 'a'),
      ] }
      return { ok: true, nodes: [lessonNodes[0], n(2, '', '', 'video', { src: 'https://ucontent.cdn.unipus.cn/' + source + '.mp4' }), n(3, '提交', 'btn', 'a')] }
    } })).result
  const first = await read()
  assert.equal(first.material, 'Travel Words & tips: Bali')
  loaded = 100
  assert.equal((await read()).group, first.group)
  intro = 'Updated'
  assert.notEqual((await read()).group, first.group)
  intro = 'Travel'
  source = 'second'
  assert.notEqual((await read()).group, first.group)
  source = 'first'
  prompt = 'Question: How do they get to work?'
  const withQuestion = await read()
  assert.equal(withQuestion.material, 'Travel Words & tips: Bali ' + prompt)
  assert.notEqual(withQuestion.group, first.group)
  loaded = 55
  assert.equal((await read()).group, withQuestion.group)
  prompt = 'Question: What do they like about it?'
  assert.notEqual((await read()).group, withQuestion.group)
})

test('图片和文字排序只核对已拖动的选项，题干变化或重号均不提交', async () => {
  const row = (index, cls, text, tag='div', attrs={}) => ({index,tag,text,visible:true,attributes:{class:cls,...attrs}})
  const action = row(12,'btn','提 交','a')
  let order = 'AB', version = '1', textRows = false
  const host = ({op,args}) => {
    if (op === 'document.list') return {ok:true,documents:[lessonDocument]}
    assert.equal(op,'document.query')
    if (args.selector.includes('sortable-list-wrapper')) return {ok:true,nodes:Array.from(order,(c,i)=>[
      row(i*3+1,'sortable-list-question-no',(i+1)+'. ' + (textRows ? 'Place ' + version + i : '')),
      ...(textRows ? [] : [row(i*3+2,'','','img',{src:'https://example.org/' + version + i})]),
      row(i*3+3,'sequence-reply-view-item-text',c + '. sentence ' + c),
    ]).flat()}
    if (args.selector.includes('question-common-abs-reply')) return {ok:true,nodes:[row(1,'question-common-abs-reply',''),action]}
    return {ok:true,nodes:[lessonNodes[0],action]}
  }
  const run = (tool='lesson_exercise',args={}) => execute({packageFile:learnerArtifact,tool,args,host})
  const first = (await run()).result
  assert.equal(first.sequence,true)
  assert.deepEqual(first.questions.map(q=>q.selected),[['A'],['B']])
  const args = {expected_lesson:lessonTitle,group:first.group,answers:[{number:1,label:'B'},{number:2,label:'A'}]}
  assert.equal((await run('lesson_answer',{...args,advance:true})).result.status,'selection_mismatch')
  order = 'BA'
  assert.equal((await run('lesson_answer',args)).result.status,'selected_answers')
  version = '2'
  assert.equal((await run('lesson_answer',{...args,advance:true})).result.status,'group_changed')
  order = 'AA'
  assert.equal((await run()).result.status,'unavailable')
  textRows = true
  order = 'AB'
  const words = (await run()).result
  assert.equal(words.sequence, true)
  assert.deepEqual(words.questions.map(q => q.stem), ['Place 20', 'Place 21'])
  const matched = { ...args, group: words.group }
  assert.equal((await run('lesson_answer', matched)).result.status, 'selection_mismatch')
  order = 'BA'
  assert.equal((await run('lesson_answer', matched)).result.status, 'selected_answers')
  version = '3'
  assert.equal((await run('lesson_answer', matched)).result.status, 'group_changed')
})

test('共享词库只返回一次，按实际选中状态批量补齐答案', async () => {
  const base = { packageFile: learnerArtifact, documents: [lessonDocument] }
  const row = (index, cls, text) => ({ index, visible: true, text, attributes: { class: cls } })
  const footer = { ...row(10, 'btn', '下一题'), tag: 'a' }
  let applied = false
  const query = args => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply') ? [
    row(1, 'question-common-abs-reply'), row(2, 'ques-title', '1 Fill the first blank.'),
    row(3, 'option isNotReview selected', 'AFirst'), row(4, 'option isNotReview', 'BSecond'),
    row(5, 'question-common-abs-reply'), row(6, 'ques-title', '2 Fill the second blank.'),
    row(7, 'option isNotReview', 'AFirst'), row(8, applied ? 'option isNotReview selected' : 'option isNotReview', 'BSecond'),
    footer,
  ] : [lessonNodes[0], footer] })
  const read = await execute({ ...base, tool: 'lesson_exercise', query })
  assert.deepEqual(read.result.shared_options, [{ label: 'A', text: 'First' }, { label: 'B', text: 'Second' }])
  assert.deepEqual(read.result.questions.map(({ options, selected }) => ({ options, selected })), [
    { options: [], selected: ['A'] }, { options: [], selected: [] },
  ])
  const metadata = await execute({ ...base, tool: 'lesson_exercise', args: { metadata_only: true }, query })
  assert.equal(metadata.result.group, read.result.group)
  assert.equal(metadata.result.question_count, 2)
  assert.equal(metadata.result.questions, undefined)
  assert.equal(metadata.result.shared_options, undefined)
  for (const [text, valid] of [
    ['{"answers":{"2":"b. Second","1":"First"}}', true],
    ['["A. Second","B"]', false],
  ]) {
    const suggested = await execute({
      ...base, tool: 'lesson_suggest', args: { expected_lesson: lessonTitle, group: read.result.group },
      host: ({ op, args }) => {
        if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
        if (op === 'document.query') return query(args)
        assert.equal(op, 'model.generate')
        return { ok: true, text }
      },
    })
    assert.equal(suggested.result.status, valid ? 'suggested' : 'answer_unavailable')
    if (valid) assert.deepEqual(suggested.result.answers.map(answer => answer.selected), [['A'], ['B']])
    else assert.match(suggested.result.message, /第 1 题/)
  }
  const written = await execute({
    ...base, tool: 'lesson_answer', args: { expected_lesson: lessonTitle, group: read.result.group,
      answers: [{ number: 1, label: 'A' }, { number: 2, label: 'B' }] },
    host: ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') return query(args)
      assert.equal(op, 'document.edit')
      assert.deepEqual(args.edits, [{ action: 'click', selector: '.question-common-abs-reply .option', nth: 4 }])
      applied = true
      return { ok: true, applied: 1 }
    },
  })
  assert.equal(written.result.status, 'selected_answers')
})

test('生成并填写前重新核对题组，模型等待期间切题时不写入', async () => {
  const base = { packageFile: learnerArtifact, documents: [lessonDocument] }
  const footer = { index: 6, tag: 'a', visible: true, text: '下一题', attributes: { class: 'btn' } }
  let switched = false
  const query = args => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply') ? [
    { index: 1, visible: true, attributes: { class: 'question-common-abs-reply' } },
    { index: 2, visible: true, text: switched ? '2 Another question?' : '1 Which answer?', attributes: { class: 'ques-title' } },
    { index: 3, visible: true, text: 'A Option', attributes: { class: 'option isNotReview' } },
    footer,
  ] : [lessonNodes[0], footer] })
  const read = await execute({ ...base, tool: 'lesson_exercise', query })
  const { result, calls } = await execute({
    ...base, tool: 'lesson_suggest', args: { expected_lesson: lessonTitle, group: read.result.group, apply: true },
    host: ({ op, args }) => {
      if (op === 'document.list') return { ok: true, documents: [lessonDocument] }
      if (op === 'document.query') return query(args)
      assert.equal(op, 'model.generate')
      switched = true
      return { ok: true, text: 'A' }
    },
  })
  assert.equal(result.status, 'group_changed')
  assert(!calls.some(call => call.op === 'document.edit'))
})
