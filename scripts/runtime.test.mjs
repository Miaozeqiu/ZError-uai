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
    query: () => ({ ok: true, nodes: learningMenu(true) }),
  })
  assert.equal(result.progress, '已完成')
  assert.equal(result.title, lessonTitle)
  assert(!Object.hasOwn(result, 'lessons'))
  assert.deepEqual(calls.map(call => call.op), ['document.list', 'document.query'])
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
        if (args.selector.includes('data-role')) return { ok: true, nodes: learningMenu(phase === 2) }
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

test('听力材料与题干音频都关联到当前题组，缺少转写时不请求模型', async () => {
  const ready = [{ ...lessonNodes[0], index: 1 }, {
    index: 2, tag: 'a', visible: true, text: '下一题', attributes: { class: 'btn' },
  }]
  const media = (index, title) => ({ index, tag: 'audio', visible: false, attributes: { title } })
  const rows = [
    media(3, 'http://ucampus.cdn.unipus.cn/examples/material.mp3#duration=1'),
    { index: 4, visible: true, attributes: { class: 'question-common-abs-reply' } },
    { index: 5, visible: true, text: '1', attributes: { class: 'ques-title' } },
    media(6, 'https://ucampus.cdn.unipus.cn/examples/question.mp3'),
    { index: 7, visible: true, text: 'AOption', attributes: { class: 'option isNotReview' } },
  ]
  const query = args => ({ ok: true, nodes: args.selector.includes('question-common-abs-reply') ? rows : ready })
  const read = await execute({ packageFile: learnerArtifact, documents: [lessonDocument], tool: 'lesson_exercise', query })
  assert.deepEqual(read.result.audio, [
    'https://ucampus.cdn.unipus.cn/examples/material.mp3',
    'https://ucampus.cdn.unipus.cn/examples/question.mp3',
  ])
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
