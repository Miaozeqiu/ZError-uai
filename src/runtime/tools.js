const text = { type: 'string' }
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const array = (items, maxItems) => ({ type: 'array', items, maxItems })
const item = object({ tag: text, text, selector: text }, ['tag', 'text', 'selector'])
const page = object({ url: text, items: array(item, 24), total: { type: 'integer', minimum: 0 }, truncated: { type: 'boolean' } }, ['url', 'items', 'total', 'truncated'])
const flag = { type: 'boolean' }
const count = { type: 'integer', minimum: 0 }
const courseSummary = object({ title: text, completed: count, total: count }, ['title'])
const lesson = object({ title: text, status: { type: 'string', enum: ['已完成', '未开始', '学习中', '进行中', '未完成', '未知'] }, required: flag }, ['title', 'status', 'required'])

export const tools = [{
  name: 'inspect',
  description: '只读识别当前 U校园 AI 版网页中的标题、导航和按钮；每个授权文档最多 24 项、最多四个文档。不读取输入框值，不登录或提交，也不根据界面猜测任务完成。',
  parameters: object({ offset: { type: 'integer', minimum: 0, maximum: 10000 }, limit: { type: 'integer', minimum: 1, maximum: 24 } }),
  result: object({ status: { type: 'string', enum: ['observed'] }, message: text, pages: array(page, 4) }, ['status', 'message', 'pages']),
  commands: ['document.list', 'document.query'],
}, {
  name: 'login',
  description: '登录 U校园 AI 版并核对用户头像。使用宿主安全凭据卡登录，默认勾选页面协议。账号和密码只填安全卡。遇到验证码或身份核验请让用户在网页完成。',
  parameters: {
    ...object({
      accept_terms: { type: 'boolean', description: '仅在用户要求关闭协议自动勾选时传 false。' },
      replace_credentials: { type: 'boolean', description: '仅在凭据被拒绝或用户要求重填时传 true。' },
    }),
    description: '常规登录直接传 {}。',
  },
  result: object({ status: { type: 'string', enum: ['logged_in', 'terms_required', 'credentials_required', 'credentials_rejected', 'verification_required', 'form_unavailable', 'page_changed', 'login_rejected', 'pending'] }, message: text, loggedIn: flag }, ['status', 'message', 'loggedIn']),
  commands: ['document.list', 'document.query', 'document.navigate', 'document.click', 'browser.wait', 'credentials.request', 'credentials.fill'],
}, {
  name: 'logout',
  description: '退出当前 U校园 AI 版账号并核对结果。退出后如跳转到统一认证域名，先回到 https://uai.unipus.cn/，再核验退出状态。',
  parameters: {
    ...object({
      verify_only: { type: 'boolean', description: '为 true 时只核验当前登录状态，不点击退出。普通退出时省略。' },
    }),
    description: '普通退出直接传 {}。仅核验退出状态时直接传 {"verify_only":true}。',
  },
  result: object({ status: { type: 'string', enum: ['logged_out', 'already_logged_out', 'still_logged_in', 'page_changed', 'menu_unavailable', 'pending'] }, message: text, loggedOut: flag }, ['status', 'message', 'loggedOut']),
  commands: ['document.list', 'document.query', 'document.click', 'browser.wait'],
}, {
  name: 'courses',
  description: '打开校内课程中心并返回在学教程名称、已学任务数和总数。传入 tutorial 时，按唯一匹配的教程打开并核对名称。',
  parameters: object({ tutorial: { type: 'string', description: '要打开的教程名称。留空只列出课程及学习进度。' } }),
  result: object({ status: { type: 'string', enum: ['listed', 'opened', 'opening', 'login_required', 'unavailable', 'ambiguous', 'not_found'] }, message: text, title: text, url: text, courses: array(courseSummary, 12), truncated: flag }, ['status', 'message']),
  commands: ['document.list', 'document.query', 'document.navigate', 'document.click', 'browser.wait'],
}, {
  name: 'course_outline',
  description: '读取当前教程可见章节和任务状态。传入 chapter 时切换到指定章节并重新读取；未知状态按未知返回。',
  parameters: object({ chapter: { type: 'integer', minimum: 1, maximum: 999, description: '先读取目录，使用回执中的章节编号。' } }),
  result: object({ status: { type: 'string', enum: ['observed', 'wrong_page', 'unavailable', 'not_found'] }, message: text, title: text, chapters: array(object({ number: { type: 'integer', minimum: 1 }, name: text, active: flag }, ['number', 'name', 'active']), 40), tasks: array(lesson, 24), truncated: flag }, ['status', 'message']),
  commands: ['document.list', 'document.query', 'document.click', 'browser.wait'],
}]
