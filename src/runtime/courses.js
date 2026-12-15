const origin = 'https://uai.unipus.cn'
const catalogPath = '/app/cmgt/course-management'
const detailPath = /^\/app\/cmgt\/resource-detail\/\d+\/?$/
const cardSelector = '.ant-tabs-tabpane-active .course-card-stu'
const bookSelector = '[class*="courses-info_nameLabel__"]'
const chapterSelector = '[class*="courses-unit_unitName__"]'
const tabSelector = '[class*="unipus-tabs_tabItemContainer__"]'
const lessonSelector = '.ant-collapse-header:has([class*="courses-unit_nodeHeader__"])'
const stateSelector = '[class*="courses-unit_taskItemContainer__"]'
const completionSelector = `${stateSelector} [class*="courses-unit_nodeCompleteState__"]`
const normalize = value => String(value || '').replace(/\s+/g, ' ').trim()
const sitePath = url => String(url || '').startsWith(origin + '/') ? String(url).slice(origin.length).split(/[?#]/, 1)[0] : ''

function* host(op, args = {}) {
  const receipt = yield { op, args }
  if (!receipt?.ok || receipt.error || receipt.denied) throw new Error(receipt?.reason === 'document_changed' ? '页面正在切换，请重新读取教程。' : 'U校园未能核对当前教程页面。')
  return receipt
}

function* currentDocument() {
  const { documents = [] } = yield* host('document.list')
  return sitePath(documents[0]?.url) ? documents[0] : undefined
}

function* awaitPage(pathMatches, read, attempts = 6) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const document = yield* currentDocument()
    if (document && pathMatches(sitePath(document.url))) {
      const observed = yield* read(document)
      if (observed) return { document, observed }
    }
    if (attempt + 1 < attempts) yield* host('browser.wait', { ms: 280 })
  }
}

const visible = node => node.visible && !node.disabled
const result = (status, message, extra = {}) => ({ status, message, ...extra })

function* readCatalog(document) {
  const { nodes = [], truncated } = yield* host('document.query', {
    document, selector: `${cardSelector}, ${cardSelector} .course-name p[title], .ant-tabs-tabpane-active .ant-empty`, limit: 40,
  })
  const cards = nodes.filter(node => visible(node) && /(?:^|\s)course-card-stu(?:\s|$)/.test(node.attributes?.class || ''))
  const titles = nodes.filter(node => visible(node) && node.tag === 'p' && node.attributes?.title)
  const courses = cards.flatMap((card, index) => {
    // The host can omit positional selectors for deep DOM. Associate the
    // card and its title by document order, then open by the unique title.
    const rawTitle = titles.find(node => node.index > card.index && node.index < (cards[index + 1]?.index ?? Infinity))?.attributes?.title
    const title = normalize(rawTitle)
    if (!title || title.length > 200) return []
    const count = normalize(card.text).match(/已学任务\s*[:：]?\s*(\d+)\s*\/\s*(\d+)/)
    return [{ title, rawTitle, ...(count ? { completed: Number(count[1]), total: Number(count[2]) } : {}) }]
  })
  if (courses.length || nodes.some(node => visible(node) && /(?:^|\s)ant-empty(?:\s|$)/.test(node.attributes?.class || ''))) {
    return { courses, truncated: Boolean(truncated) }
  }
}

function* readBookName(document) {
  const { nodes = [] } = yield* host('document.query', { document, selector: bookSelector, limit: 4 })
  const title = normalize(nodes.find(visible)?.text)
  return title || undefined
}

export function* coursesFlow(args) {
  let document = yield* currentDocument()
  if (!document || /\/sso\/login/i.test(sitePath(document.url))) return result('login_required', '请先在 U 校园 AI 版登录。')
  if (sitePath(document.url) !== catalogPath) yield* host('document.navigate', { document, url: origin + catalogPath })
  const catalog = yield* awaitPage(path => path === catalogPath, readCatalog)
  if (!catalog) return result('unavailable', '尚未看到校内课程的在学教程列表。')
  document = catalog.document
  const { courses, truncated } = catalog.observed
  const summaries = courses.slice(0, 12).map(({ rawTitle, ...item }) => item)
  const details = { courses: summaries, truncated: truncated || courses.length > summaries.length }
  const requested = normalize(args.tutorial).toLowerCase()
  if (!requested) return result('listed', '已读取当前在学教程及页面显示的任务进度。', details)
  const exact = courses.filter(course => course.title.toLowerCase() === requested)
  const matches = exact.length ? exact : requested.length >= 2 ? courses.filter(course => course.title.toLowerCase().includes(requested)) : []
  if (matches.length !== 1 || (!exact.length && truncated)) return result(matches.length ? 'ambiguous' : 'not_found', matches.length ? '请按完整教程名选择。' : '当前列表未找到该教程。', details)
  const course = matches[0]
  const selector = `${cardSelector}:has(.course-name p[title=${JSON.stringify(course.rawTitle)}]) .link-to-course`
  const { nodes = [] } = yield* host('document.query', { document, selector, limit: 2 })
  if (nodes.length !== 1 || !visible(nodes[0])) return result('unavailable', '所选教程的入口当前不可用。', details)
  yield* host('document.click', { document, selector: nodes[0].selector || selector })
  const opened = yield* awaitPage(path => detailPath.test(path), readBookName)
  if (!opened || opened.observed !== course.title) return result('opening', '已操作所选教程入口，请核对当前页面。', { title: course.title })
  return result('opened', '已打开并核对教程名称。', { title: course.title, url: origin + sitePath(opened.document.url) })
}

function* readOutline(document) {
  const { nodes = [], truncated } = yield* host('document.query', {
    document, selector: [bookSelector, tabSelector, chapterSelector, lessonSelector, stateSelector, completionSelector].join(', '), limit: 40,
  })
  const onPage = nodes.filter(visible)
  const byClass = token => onPage.filter(node => String(node.attributes?.class || '').includes(token))
  const title = normalize(byClass('courses-info_nameLabel__')[0]?.text).slice(0, 140)
  const heading = normalize(byClass('courses-unit_unitName__')[0]?.text).slice(0, 140)
  const chapters = nodes.filter(node => String(node.attributes?.class || '').includes('unipus-tabs_tabItemContainer__')).flatMap((node, index) => {
    const name = normalize(node.text).slice(0, 140)
    if (!name || !visible(node)) return []
    const number = Number(name.match(/^第\s*(\d+)\s*章(?:\s|$)/)?.[1]) || index + 1
    const active = node.attributes.class.includes('unipus-tabs_tabActive__')
    return [{ number, name: active && heading ? heading : name, nth: index + 1, active }]
  })
  if (!title || (!chapters.length && !heading)) return undefined
  if (!chapters.length) chapters.push({ number: 1, name: heading, active: true })
  const headers = onPage.filter(node => /(?:^|\s)ant-collapse-header(?:\s|$)/.test(node.attributes?.class || '')).reverse()
  const completion = byClass('courses-unit_nodeCompleteState__')
  const containers = byClass('courses-unit_taskItemContainer__')
  const tasks = containers.slice(0, 24).map((node, index) => {
    const header = headers.find(item => item.index < node.index)
    const raw = normalize(node.text)
    const marker = normalize(completion.find(item => item.index > node.index && item.index < (containers[index + 1]?.index ?? Infinity))?.text)
    const status = /^(已完成|未开始|学习中|进行中|未完成)$/.test(marker) ? marker
      : raw.match(/(?:必修|选修)\s*(已完成|未开始|学习中|进行中|未完成)$/)?.[1] || '未知'
    return {
      title: normalize(header?.text || raw.replace(/(?:必修|选修).*$/, '')).slice(0, 140),
      status, required: /必修\s*(?:已完成|未开始|学习中|进行中|未完成)?$/.test(raw),
    }
  }).filter(task => task.title)
  return { title, chapters, tasks, truncated: Boolean(truncated) }
}

export function* outlineFlow(args) {
  const document = yield* currentDocument()
  if (!document || !detailPath.test(sitePath(document.url))) return result('wrong_page', '请先打开需要查看的教程。')
  let outline = yield* readOutline(document)
  if (!outline) return result('unavailable', '当前教程目录未加载。')
  const chapters = () => outline.chapters.map(({ nth, ...chapter }) => chapter)
  if (args.chapter !== undefined) {
    const chapter = outline.chapters.find(row => row.number === args.chapter)
    if (!chapter) return result('not_found', '当前教程目录未找到指定章节。', { chapters: chapters() })
    if (!chapter.active) {
      yield* host('document.click', { document, selector: tabSelector, nth: chapter.nth })
      const read = yield* awaitPage(path => path === sitePath(document.url), function* (current) {
        const fresh = yield* readOutline(current)
        if (fresh?.chapters.some(row => row.number === chapter.number && row.active)) return fresh
      }, 5)
      if (!read) return result('unavailable', '尚未核对到指定章节已选中。', { chapters: chapters() })
      outline = read.observed
    }
  }
  return result('observed', '已读取当前可见任务及页面标记。', {
    title: outline.title, chapters: chapters(), tasks: outline.tasks, truncated: outline.truncated,
  })
}
