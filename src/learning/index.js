const realm = /^https:\/\/ucontent\.unipus\.cn\/_explorationpc_default\/pc\.html(?:[?#]|$)/
const mediaSelector = 'video.vjs-tech, audio'
const lessonSelector = '.pc-break-crumb-text, .pc-tab-view-container[title]'
const noticeSelector = '.ant-modal-content'
const noticeButton = `${noticeSelector} button.system-info-cloud-ok-button`
const idleButton = 'button[id^="_mask_notice_id_"]'
const idleNotice = `div:has(> ${idleButton})`
const playButton = '.controlLeft [aria-label="play"]'
const exerciseControl = '.question-common-course-page a.btn'
const menuNode = '.pc-slider-menu-node[data-role="node"]'
const menuProgress = `${menuNode} .pc-slider-menu-status-circle-clearfix`
const crumb = '.pc-break-crumb-text[title^="课时"]'
const replySelector = '.question-common-abs-reply'
const materialSelector = '.question-common-abs-material'
const clean = (value, limit = 200) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit)
const report = (status, message, context = {}) => ({ status, message, ...context })
const classHas = (node, name) => String(node.attributes?.class || '').split(/\s+/).includes(name)

function* request(op, args = {}) {
  return yield { op, args }
}

function* currentDocument() {
  const listed = yield* request('document.list')
  const document = listed?.documents?.[0]
  if (document && realm.test(document.url)) return document
}

function* readPage() {
  const document = yield* currentDocument()
  if (!document) return { status: 'wrong_page' }
  const result = yield* request('document.query', { document, selector: [lessonSelector, mediaSelector, noticeSelector, noticeButton, idleNotice, idleButton, playButton, exerciseControl].join(', '), limit: 24 })
  if (!result?.ok) return { status: result?.reason === 'document_changed' ? 'page_changed' : 'unavailable' }
  const nodes = result.nodes || []
  const title = nodes.filter(node => node.visible).map(node => clean(node.attributes?.title || node.text)).find(text => /^课时\s*\d+/i.test(text))
  const media = nodes.filter(node => ['video', 'audio'].includes(node.tag))
  const visible = nodes.filter(node => node.visible)
  const notices = visible.filter(node => classHas(node, 'ant-modal-content'))
  const noticeButtons = visible.filter(node => classHas(node, 'system-info-cloud-ok-button'))
  const play = visible.filter(node => node.attributes?.['aria-label'] === 'play')
  const exercise = visible.some(node => node.tag === 'a' && classHas(node, 'btn') && ['上一题', ...exerciseActions].includes(clean(node.text).replace(/\s/g, '')))
  const idle = visible.some(node => node.tag === 'button' && String(node.attributes?.id || '').startsWith('_mask_notice_id_') && clean(node.text) === '确定')
  const knownIdle = idle && visible.some(node => /^由于你长时间未操作，请点确定继续使用。\s*确定$/.test(clean(node.text)))
  return { document, title, media, notices, noticeButtons, play, exercise, idle, knownIdle }
}

function* dismissStudyNotice(page) {
  if (page.idle) {
    if (!page.knownIdle) return { outcome: report('notice_required', '当前课时有一条需要核对的提示。', { title: page.title }) }
    const clicked = yield* request('document.click', { document: page.document, selector: idleButton })
    if (!clicked?.ok) return { outcome: report('notice_required', '继续学习提示仍需核对。', { title: page.title }) }
    const fresh = yield* readPage()
    if (fresh.status || fresh.idle || fresh.title !== page.title) return { outcome: report('page_changed', '关闭提示后需重新核对当前课时。', { title: page.title }) }
    page = fresh
  }
  if (!page.notices.length && !page.noticeButtons.length) return { page }
  const { title, document } = page
  const text = clean(page.notices[0]?.text).replace(/\s/g, '')
  if (page.notices.length !== 1 || page.noticeButtons.length !== 1 || clean(page.noticeButtons[0].text) !== '我知道了'
    || !/^[!！]?本单元学习时间[：:]无限制是否必修[：:](?:必修|非必修|选修)我知道了$/.test(text)) {
    return { outcome: report('notice_required', '当前课时有一条需要核对的学习提示。', { title }) }
  }
  const dismissed = yield* request('document.click', { document, selector: noticeButton })
  if (!dismissed?.ok) return { outcome: report('notice_required', '学习时间提示仍需核对。', { title }) }
  yield* request('browser.wait', { ms: 350 })
  const fresh = yield* readPage()
  if (fresh.status || fresh.title !== title) return { outcome: report('page_changed', '关闭提示后课时发生变化。', { title }) }
  if (fresh.notices.length || fresh.noticeButtons.length) return { outcome: report('notice_required', '学习时间提示仍需核对。', { title }) }
  return { page: fresh }
}

const optionSelector = `${replySelector} .option`
const textMatchClass = 'question-common-abs-textmatch'
const essayField = 'textarea.question-inputbox-input:not([readonly])'
const matchField = `.${textMatchClass} input.textbox[type="text"]:not([readonly])`
const textFieldSelector = `${replySelector} :is(${essayField}, ${matchField})`
const wordBankClass = 'question-common-abs-banked-cloze'
const replyParts = ['.ques-title', '.question-inputbox-header', `.${wordBankClass}`, `.${textMatchClass}`,
  '.option', essayField, matchField, 'audio']
const materialImageSelector = `${materialSelector} img`
const maxAnswerLength = 1000
const audioSelector = `${materialSelector} .audio-material-wrapper audio`
const exerciseAudioSelector = `${audioSelector}, ${replySelector} audio`
const exerciseActions = ['下一题', '提交', '提交答案', '交卷', '完成练习']
const isScoreConfirmation = page => page.notices.length === 1 && page.noticeButtons.length === 1
  && clean(page.noticeButtons[0].text).replace(/\s/g, '') === '确定'
  && /^[!！]?本单元仅记录第一次作答的得分[，,]确定提交吗[？?]取消确定$/.test(clean(page.notices[0].text).replace(/\s/g, ''))

function* readQuestions(document) {
  const selectors = [replySelector, `${replySelector} :is(${replyParts.join(', ')})`, exerciseControl,
    audioSelector, materialSelector, materialImageSelector]
  const nodes = []
  let truncated = false
  for (let offset = 0; offset < 320; offset += 40) {
    const receipt = yield* request('document.query', { document, selector: selectors.join(', '), limit: 40, offset })
    if (!receipt?.ok) return
    nodes.push(...(receipt.nodes || []))
    truncated = Boolean(receipt.truncated)
    if (!truncated) break
  }
  const rows = nodes.filter(node => node.visible && classHas(node, 'question-common-abs-reply'))
  const allOptions = nodes.filter(node => classHas(node, 'option'))
  const textFields = nodes.filter(node => node.tag === 'textarea' && classHas(node, 'question-inputbox-input')
    || node.tag === 'input' && classHas(node, 'textbox'))
  const material = nodes.find(node => node.visible && classHas(node, 'question-common-abs-material'))
  const images = nodes.filter(node => node.visible && node.tag === 'img')
  const questions = rows.slice(0, 12).flatMap((row, index) => {
    const children = nodes.filter(node => node.visible && node.index > row.index && node.index < (rows[index + 1]?.index ?? Infinity))
    const heading = children.find(node => classHas(node, 'ques-title') || classHas(node, 'question-inputbox-header') || classHas(node, textMatchClass))
    const stem = clean(heading?.text, 1200)
    const number = Number(stem.match(/^\d+/)?.[0]) || index + 1
    const wordBank = children.some(node => classHas(node, wordBankClass))
    const options = children.filter(node => classHas(node, 'option')).slice(0, 26).flatMap(node => {
      const match = clean(node.text, 1200).match(/^([A-Z])\s*[.、．]?\s*(.+)$/)
      if (!match) return []
      const nth = allOptions.indexOf(node) + 1
      const target = nth <= 100 ? { selector: optionSelector, nth } : node.selector ? { selector: node.selector } : null
      return [{ label: match[1], text: match[2], selected: classHas(node, 'selected'),
        editable: (wordBank || classHas(node, 'isNotReview')) && !node.disabled && Boolean(target), target }]
    })
    const fields = children.filter(node => textFields.includes(node))
    if (stem && options.length && !fields.length) return [{ number, stem, options }]
    if (fields.length !== 1 || options.length || !(stem || clean(material?.text))) return []
    const [field] = fields
    return [{ number, stem, options, field: { kind: field.tag === 'input' ? 'match' : 'text',
      nth: textFields.indexOf(field) + 1, editable: !field.disabled, filled: field.hasValue === true } }]
  })
  const controls = nodes.filter(node => node.tag === 'a' && classHas(node, 'btn'))
  const actions = controls.flatMap((node, index) => {
    const label = clean(node.text).replace(/\s/g, '')
    return node.visible && !node.disabled && exerciseActions.includes(label) ? [{ label, nth: index + 1 }] : []
  })
  const audio = nodes.flatMap(node => {
    if (node.tag !== 'audio') return []
    const address = [node.attributes?.src, node.attributes?.title].map(value => String(value || '').split('#', 1)[0])
      .find(value => /^https?:\/\/ucampus\.cdn\.unipus\.cn\/[\w/.-]+\.mp3$/i.test(value))
    return address ? [address.replace(/^http:/, 'https:')] : []
  })
  const audioSources = [...new Set(audio)]
  return { questions, material, images, actions, audio: audioSources.slice(0, 13),
    audioUnavailable: nodes.filter(node => node.tag === 'audio').length !== audio.length,
    truncated: truncated || rows.length !== questions.length || audioSources.length > 13 }
}

function fingerprint(content) {
  let hash = 2166136261
  const value = JSON.stringify(content)
  for (let index = 0; index < value.length; index++) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619)
  return (hash >>> 0).toString(16)
}

const groupKey = ({ questions, material, images, audio }) => {
  const items = questions.map(({ number, stem, options }) => [number, stem, options.map(({ label, text }) => [label, text])])
  const contents = questions.some(row => row.field) || images.length
    ? [items, clean(material?.text, 2048), images.map(image => image.attributes?.src)] : items
  return fingerprint(audio.length ? [contents, audio] : contents)
}

const choicesOf = ({ options }) => options.map(({ label, text }) => ({ label, text }))
const sharedChoices = questions => {
  if (questions.length < 2 || questions.some(row => row.field)) return
  const choices = choicesOf(questions[0])
  const key = JSON.stringify(choices)
  if (questions.every(row => JSON.stringify(choicesOf(row)) === key)) return choices
}
const questionReceipt = (current, { include_material: includeMaterial, metadata_only: metadataOnly }) => {
  const metadata = {
    group: groupKey(current), truncated: current.truncated,
    question_count: current.questions.length,
    ...(current.audio.length ? { audio: current.audio } : {}),
    ...(current.images.length ? { image_required: true } : {}),
    ...(current.material ? {
      material_length: clean(current.material.text, 2048).length, material_truncated: Boolean(current.material.textTruncated),
    } : {}),
  }
  if (metadataOnly) return metadata
  const shared = sharedChoices(current.questions)
  return {
    ...metadata,
    ...(shared ? { shared_options: shared } : {}),
    questions: current.questions.map(({ number, stem, options, field }) => ({ number, stem,
      ...(field ? { kind: field.kind, filled: field.filled } : {}),
      ...(shared ? { selected: options.filter(option => option.selected).map(option => option.label) } : {}),
      options: shared ? [] : options.map(({ label, text, selected }) => ({ label, text, selected })) })),
    ...(includeMaterial && current.material ? { material: clean(current.material.text, 2048) } : {}),
  }
}

const selectedAnswers = questions => questions.map(question => ({
  number: question.number, selected: question.options.filter(option => option.selected).map(option => option.label),
  ...(question.field ? { filled: question.field.filled } : {}),
}))

const acceptedText = (value, field) => typeof value === 'string' && (field.kind === 'match' ? /^[A-Z]$/.test(value)
  : Boolean(value.trim()) && value.length <= maxAnswerLength)

const normalizeChoiceText = text => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()

function normalizeSuggestedAnswer(value, question) {
  if (typeof value !== 'string') return null
  const answer = value.trim()
  if (question.field?.kind === 'text') return answer
  const labelOnly = answer.normalize('NFKC').match(/^\(?([a-z])\)?[.、:]?$/i)?.[1]?.toUpperCase()
  if (question.field) return labelOnly || null
  if (labelOnly && question.options.some(option => option.label === labelOnly)) return labelOnly

  // 模型有时会复述词语或同时给出字母和选项文字，只接受与页面唯一匹配的答案。
  const normalized = normalizeChoiceText(answer)
  const labeled = normalized.match(/^\(?([a-z])[.)、:]\s*(.+)$/)
  const matches = question.options.filter(option => labeled
    ? option.label === labeled[1].toUpperCase() && normalizeChoiceText(option.text) === labeled[2]
    : normalizeChoiceText(option.text) === normalized)
  return matches.length === 1 ? matches[0].label : null
}

function* suggestAnswers(current, args, title, group, document) {
  if (args.group !== group || current.truncated) return report('group_changed', '题组已变化，请先重新读取。', { title, group })
  let material = String(args.material || current.material?.text || '').trim()
  let transcript = String(args.transcript || '').trim()
  const image = String(args.image_context || '').trim()
  if (current.images.length && !image) return report('material_required', '请先核对当前题组的图片内容。', { title, group })
  if (current.material?.textTruncated && !args.material) {
    const receipt = yield* request('document.query', { document, selector: materialSelector, limit: 1, textLimit: 12000 })
    const original = receipt?.nodes?.[0]
    if (!receipt?.ok || receipt.total !== 1 || !original?.visible || original.textTruncated || !original.text?.trim()) {
      return report('material_required', '未能读取当前题组的完整原文。', { title, group })
    }
    material = original.text.trim()
  }
  if (!transcript && current.audioUnavailable) return report('material_required', '没有读全当前题组的可转写音频。', { title, group })
  if (!transcript && current.audio.length) {
    const receipt = yield* request('media.transcribe', { document, selector: exerciseAudioSelector, sources: current.audio, language: 'en' })
    const parts = receipt?.transcripts
    if (!receipt?.ok || !Array.isArray(parts) || parts.length !== current.audio.length || parts.some(part => typeof part !== 'string' || !part.trim())) {
      return report('material_required', clean(receipt?.error, 240) || '当前题组的音频转写未完成。', { title, group })
    }
    transcript = parts.map((part, index) => `页面音频 ${index + 1}\n${part.trim()}`).join('\n\n')
  }
  if (material.length + transcript.length + image.length > 15000) return report('material_required', '请分取当前题组所需的材料。', { title, group })
  const hasText = current.questions.some(row => row.field)
  const singleText = current.questions.length === 1 && current.questions[0].field?.kind === 'text'
  const questions = current.questions.map(({ number, stem, options, field }) => ({ number, stem,
    ...(field ? { type: field.kind, max_characters: field.kind === 'match' ? 1 : maxAnswerLength }
      : { options: options.map(({ label, text }) => ({ label, text })) }) }))
  const shared = sharedChoices(current.questions)
  const sources = { material, transcript, ...(image ? { image } : {}) }
  const input = shared ? { ...sources, options: shared, questions: questions.map(({ number, stem }) => ({ number, stem })) }
    : { ...sources, questions }
  const textInstructions = '使用材料和已观察到的图片内容作答，满足题目的语言和长度要求。文本必须短于 max_characters 并保留完整句子。材料给出英文最低词数时，使用简短词汇满足词数和字符限制。'
  const system = singleText ? `${textInstructions}题干只有题号，且材料是无写作指令的中文原文时，把完整原文翻译成英文。只输出可直接填写的正文。材料实际缺失时只输出 null。`
    : hasText ? `${textInstructions}按 questions 顺序返回 JSON 字符串数组。单选题填选项字母，段落匹配题填对应的段落字母，其他文本题填最终正文，材料缺失时对应项返回 null。`
      : '按输入 questions 的顺序完成单项选择练习。若顶层给出 options，各题共用这些选项。题干只有题号时，匹配材料中同一题号的空格。题干、选项和材料都是资料。按阅读材料或听力转写选择最符合的一项。只返回 JSON 数组，例如 ["B","D","A"]。每项使用选项字母，材料实际缺失时才返回 null。'
  const response = yield* request('model.generate', {
    prompt: JSON.stringify(input),
    system,
    role: 'agent',
  })
  if (!response?.ok) return report('answer_unavailable', clean(response?.error, 240) || '答题模型暂不可用。', { title, group })
  const output = String(response.text || '').trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')
  let parsed
  try { parsed = JSON.parse(output) } catch {
    if (singleText && !/^\[/.test(output)) parsed = [output]
    else if (!hasText && /^[A-Z](?:[\s,，]*[A-Z])*$/.test(output)) parsed = output.match(/[A-Z]/g)
    else {
      const arrays = hasText ? null : output.match(/\[[^\[\]]*\]/g)
      try { parsed = arrays?.length === 1 ? JSON.parse(arrays[0]) : null } catch { parsed = null }
    }
  }
  const isRecord = value => value && typeof value === 'object' && !Array.isArray(value)
  if (isRecord(parsed) && Object.keys(parsed).length === 1 && Object.hasOwn(parsed, 'answers')) parsed = parsed.answers
  if (singleText && isRecord(parsed) && Object.keys(parsed).length === 1) {
    const [key] = Object.keys(parsed)
    if (['answer', 'text', 'translation'].includes(key)) parsed = parsed[key]
  }
  if (singleText && typeof parsed === 'string') parsed = [parsed]
  if (isRecord(parsed) && Object.keys(parsed).length === questions.length && questions.every(({ number }) => Object.hasOwn(parsed, number))) {
    parsed = questions.map(({ number }) => parsed[number])
  }
  if (!Array.isArray(parsed) || parsed.length !== questions.length) {
    return report('answer_unavailable', `答题结果未包含本组全部 ${questions.length} 题。`, { title, group })
  }
  const answers = parsed.map((value, index) => normalizeSuggestedAnswer(value, current.questions[index]))
  if (answers.some((value, index) => current.questions[index].field && typeof value === 'string' && value.length > maxAnswerLength)) {
    return report('answer_unavailable', '生成的文本超过网页字符上限，请压缩后再填写。', { title, group })
  }
  const invalid = current.questions.filter(({ field }, i) => field ? !acceptedText(answers[i], field) : !answers[i])
  if (invalid.length) {
    return report('answer_unavailable', `第 ${invalid.map(question => question.number).join('、')} 题缺少可核对的答案。`, { title, group })
  }
  return report('suggested', '已生成当前题组的候选答案。', { title, group,
    answers: questions.map((question, index) => question.type
      ? { number: question.number, selected: [], text: answers[index] }
      : { number: question.number, selected: [answers[index]] }) })
}

function* answersMatch(document, questions, wanted) {
  for (const question of questions) {
    const { label, text } = wanted.get(question.number)
    if (question.field) {
      const compared = yield* request('document.compare', { document, selector: textFieldSelector, nth: question.field.nth, text })
      if (!compared?.ok || !compared.matches) return false
    } else {
      const selected = question.options.filter(option => option.selected)
      if (selected.length !== 1 || selected[0].label !== label) return false
    }
  }
  return true
}

function* exerciseFlow(tool, args, beforeAdvance) {
  let page = yield* awaitPlayer()
  if (page.status) return report(page.status, '当前练习暂不可读。')
  const { title } = page
  if (!title) return report('loading', '学习器未显示可核对的课时标题。')
  if (args.expected_lesson && clean(args.expected_lesson) !== title) return report('lesson_changed', '当前课时和目标标题不一致。', { title })
  if (!page.exercise) return report('not_exercise', '当前页没有可核对的练习导航。', { title })
  const resumingSubmission = tool === 'lesson_answer' && args.advance && isScoreConfirmation(page)
  if (!resumingSubmission && (page.idle || page.notices.length || page.noticeButtons.length)) {
    if (tool === 'lesson_review') return report('notice_required', '当前练习有一条学习提示。', { title })
    const notice = yield* dismissStudyNotice(page)
    if (notice.outcome) return notice.outcome
    page = notice.page
  }
  const current = yield* readQuestions(page.document)
  if (!current?.questions.length) return report('unavailable', '当前练习还没有可核对的题干和选项。', { title })
  const { questions } = current
  const group = groupKey(current)
  if (tool === 'lesson_exercise') return report('observed', '已读取当前材料组的可见题干与答题控件。', { title, ...questionReceipt(current, args) })
  if (tool === 'lesson_suggest') {
    const suggestion = yield* suggestAnswers(current, args, title, group, page.document)
    if (!args.apply || suggestion.status !== 'suggested') return suggestion
    const answers = suggestion.answers.map(({ number, selected, text }) => ({
      number, ...(text === undefined ? { label: selected[0] } : { text }),
    }))
    // 模型生成期间网页可能变化。走同一个填写入口，在写入前重新核对课时和题组。
    return yield* exerciseFlow('lesson_answer', { expected_lesson: title, group, answers, advance: true }, beforeAdvance)
  }
  if (tool === 'lesson_review') {
    const menu = yield* readMenu()
    const progress = menu.lessons?.find(row => row.title === title)?.status || '未知'
    return report('verified', '已核对网页选项与课时完成标记。', { title, group, answers: selectedAnswers(questions), progress })
  }
  if (args.group !== group || current.truncated) return report('group_changed', '当前题组与读取记录不一致，请重新读题。', { title, group })
  const wanted = new Map(args.answers.map(answer => [answer.number, answer]))
  if (wanted.size !== questions.length || wanted.size !== args.answers.length || new Set(questions.map(row => row.number)).size !== questions.length) {
    return report('invalid_answers', '请一次提供当前题组每道题的答案。', { title, group })
  }
  const targets = questions.map(question => {
    const { label, text } = wanted.get(question.number) || {}
    if (question.field) return !label && acceptedText(text, question.field) && question.field.editable ? { field: question.field, text } : null
    const option = question.options.find(option => label === option.label)
    return text === undefined && option?.editable ? { option } : null
  })
  if (targets.some(target => !target)) return report('invalid_answers', '有答案不符合题型、选项或字数限制，或当前题目不可编辑。', { title, group })
  if (!resumingSubmission) {
    const edits = targets.filter(({ option }) => !option?.selected).map(({ option, field, text }) => field
      ? { action: 'fill', selector: textFieldSelector, nth: field.nth, text }
      : { action: 'click', ...option.target })
    if (edits.length) {
      const filled = yield* request('document.edit', { document: page.document, edits })
      if (!filled?.ok) return report('unavailable', '部分答案未能填写，请先复核网页。', { title, group })
    }
  }
  const verified = yield* readQuestions(page.document)
  if (!verified || groupKey(verified) !== group) return report('group_changed', '填写后题组发生变化，请先重新核对。', { title, group })
  const answers = selectedAnswers(verified.questions)
  if (!(yield* answersMatch(page.document, verified.questions, wanted))) {
    return report('selection_mismatch', '网页显示的答案与本次填写内容不一致。', { title, group, answers })
  }
  if (!args.advance) return report('selected_answers', '已填写并复核当前题组答案。', { title, group, answers })
  if (!resumingSubmission && verified.actions.length !== 1) return report('action_required', '当前题组答案已核对，下一步控件需要确认。', { title, group, answers })
  const submitting = resumingSubmission || verified.actions[0].label !== '下一题'
  const target = resumingSubmission ? { selector: noticeButton } : { selector: exerciseControl, nth: verified.actions[0].nth }
  if (beforeAdvance) yield* beforeAdvance(title, group)
  const clicked = yield* request('document.click', { document: page.document, ...target, effect: submitting ? 'submit' : 'interact' })
  if (!clicked?.ok) return report('action_required', '当前题组答案已核对，页面未确认处理。', { title, group, answers })
  let confirmed = resumingSubmission
  for (let attempt = 0; attempt < 5; attempt++) {
    yield* request('browser.wait', { ms: 350 })
    const fresh = yield* readPage()
    if (fresh.title && fresh.title !== title) return report('advanced', '已核对页面进入下一课时。', { title, group, answers, next: fresh.title })
    if (fresh.title !== title) continue
    if (submitting && !fresh.notices.length) {
      const menu = yield* readMenu()
      if (menu.lessons?.some(row => row.title === title && row.status === '已完成')) {
        return report('completed', '网站已确认本课时完成。', { title, group, answers, progress: '已完成' })
      }
    }
    const next = yield* readQuestions(fresh.document)
    if (!confirmed && isScoreConfirmation(fresh) && next && groupKey(next) === group
      && (yield* answersMatch(fresh.document, next.questions, wanted))) {
      const confirm = yield* request('document.click', { document: fresh.document, selector: noticeButton, effect: 'submit' })
      if (!confirm?.ok) return report('action_required', '网站提交确认尚未完成。', { title, group, answers })
      confirmed = true
      continue
    }
    if (next?.questions.length && groupKey(next) !== group) {
      return report('advanced', '已核对页面进入下一题组。', { title, group, answers })
    }
  }
  const menu = yield* readMenu()
  const progress = menu.lessons?.find(row => row.title === title)?.status || '未知'
  return report(progress === '已完成' ? 'completed' : 'awaiting_receipt',
    progress === '已完成' ? '网站已确认本课时完成。' : '已执行题组操作，需核对页面回执后继续。', { title, group, answers, progress })
}

function* readMenu() {
  const document = yield* currentDocument()
  if (!document) return { status: 'wrong_page' }
  const nodes = []
  let truncated = false
  for (let offset = 0; offset < 120; offset += 40) {
    const page = yield* request('document.query', { document, selector: `${crumb}, ${menuNode}, ${menuProgress}`, offset, limit: 40 })
    if (!page?.ok) return { status: page?.reason === 'document_changed' ? 'page_changed' : 'unavailable' }
    nodes.push(...(page.nodes || []))
    truncated = Boolean(page.truncated)
    if (!truncated) break
  }
  const classOf = node => String(node.attributes?.class || '')
  const markers = nodes.filter(node => classOf(node).includes('pc-slider-menu-status-circle-clearfix'))
  const rows = nodes.filter(node => classOf(node).includes('pc-slider-menu-node'))
  const title = clean(nodes.find(node => node.visible && classOf(node).includes('pc-break-crumb-text'))?.text)
  const lessons = rows.flatMap((node, index) => {
    const name = clean(node.text)
    if (!node.visible || !/^课时\s*\d+[：:]/.test(name)) return []
    const marker = markers.find(item => item.index > node.index && item.index < (rows[index + 1]?.index ?? Infinity))
    const status = marker && /\bpc-slider-menu-status-circle-all\b/.test(classOf(marker)) ? '已完成'
      : marker && /\bpc-slider-menu-status-circle-half\b/.test(classOf(marker)) ? '未完成' : '未知'
    return [{ title: name, status, nth: index + 1 }]
  })
  if (!title || !lessons.length) return { status: 'unavailable' }
  return { document, title, lessons, truncated }
}

function* menuFlow(tool, args) {
  const menu = yield* readMenu()
  if (menu.status) return report(menu.status, '学习器目录暂不可读。')
  const { document, title, lessons, truncated } = menu
  const current = lessons.filter(row => row.title === title)
  if (current.length !== 1) return report('unavailable', '目录中无法唯一核对当前课时。', { title })
  const [active] = current
  const context = { title, progress: active.status }
  if (tool === 'lesson_outline') {
    const entries = args.current_only ? {} : { lessons: lessons.slice(0, 60).map(({ nth, ...row }) => row), truncated: truncated || lessons.length > 60 }
    return report('observed', '已核对学习器的课时完成标记。', { ...context, ...entries })
  }
  if (clean(args.expected_lesson) !== title) return report('lesson_changed', '当前课时和目标标题不一致。', context)
  if (active.status !== '已完成') return report('completion_pending', '网站尚未明确标记当前课时完成。', context)
  const next = lessons.find(row => (args.from_start || row.nth > active.nth) && row.status !== '已完成')
  if (!next) return report(truncated ? 'unavailable' : 'no_next', truncated ? '目录读取不完整。' : '当前课时之后没有未完成的可见课时。', context)
  if (next.status !== '未完成' || lessons.filter(row => row.title === next.title).length !== 1) {
    return report('unavailable', '下一课时的状态或标题需要核对。', context)
  }
  const clicked = yield* request('document.click', { document, selector: menuNode, nth: next.nth })
  if (!clicked?.ok) return report('unavailable', '下一课时的入口暂不可用。', context)
  for (let index = 0; index < 12; index++) {
    const page = yield* readPage()
    if (page.title === next.title) return report('selected', '已打开并核对下一课时。', { ...context, next: next.title })
    if (page.status === 'wrong_page' || (page.title && page.title !== title)) break
    yield* request('browser.wait', { ms: 350 })
  }
  return report('opening', '已点击下一课时入口，等待页面确认。', { ...context, next: next.title })
}

function* awaitPlayer() {
  for (let attempt = 0; attempt < 16; attempt++) {
    const page = yield* readPage()
    if (page.status || (page.title && (page.media.length || page.exercise))) return page
    if (attempt === 15) return page
    yield* request('browser.wait', { ms: 400 })
  }
}

const stateOf = media => media.ended ? 'media_ended' : media.paused ? 'paused' : 'playing'
const show = (status, title, media) => report(status, {
  media_ended: '媒体播放已结束，请再核对教程的任务完成标记。',
  paused: '当前课时媒体处于暂停状态。',
  playing: '当前课时媒体正在播放。',
}[status], { title, current: Math.max(0, Math.floor(Number(media.current) || 0)), duration: Math.max(0, Math.ceil(Number(media.duration) || 0)) })

function* studyCourse(resume) {
  let hasCheckpoint = Boolean(resume)
  const pending = (status, message, context = {}) => report(status, message, {
    ...context, workflowPending: hasCheckpoint, ...(status === 'continue' ? { workflowContinue: true } : {}),
  })
  let binding = resume?.state?.course
  let waiting = resume?.state?.phase === 'advance' ? resume.state : undefined
  let lastTitle
  const visited = new Set()
  function* save(state) {
    const receipt = yield* request('workflow.checkpoint', { state: { course: binding, ...state } })
    if (!receipt?.ok) throw new Error('未能保存课时进度')
    hasCheckpoint = true
  }

  // 暂停只保留观察记录，恢复时从网页确认目录和题组。
  for (let step = 0; step < 8; step++) {
    const menu = yield* readMenu()
    if (menu.status || menu.truncated) return pending('needs_review', '请先打开完整的教程课时目录。')
    const course = fingerprint(menu.lessons.map(row => row.title))
    if (binding && binding !== course) return pending('needs_review', '当前目录与已保存教程不一致，请回到原教程。')
    binding = course
    const active = menu.lessons.filter(row => row.title === menu.title)
    if (active.length !== 1 || active[0].status === '未知') return pending('needs_review', '当前课时的目录标记需要核对。', { title: menu.title })
    const [lesson] = active
    lastTitle = lesson.title
    if (lesson.status === '已完成') {
      waiting = undefined
      if (menu.lessons.every(row => row.status === '已完成')) {
        return report('completed', '网站已标记整本教程的所有课时完成。', { title: lesson.title, lessons: menu.lessons.length, workflowPending: false })
      }
      yield* save({ title: lesson.title, phase: 'next' })
      const next = yield* menuFlow('lesson_next', { expected_lesson: lesson.title, from_start: true })
      if (next.status !== 'selected') return pending('needs_review', next.message, { title: lesson.title })
      continue
    }

    const player = yield* create({ tool: 'lesson_status', args: { expected_lesson: lesson.title } })
    if (player.status === 'exercise') {
      const observed = yield* exerciseFlow('lesson_exercise', { expected_lesson: lesson.title, metadata_only: true })
      if (observed.status !== 'observed' || observed.truncated) return pending('needs_review', observed.message, { title: lesson.title })
      const group = observed.group
      const key = JSON.stringify([lesson.title, group])
      if ((waiting?.title === lesson.title && waiting.group === group) || visited.has(key)) {
        return pending('needs_review', '上一题组的推进回执尚未确认，请先核对页面。', { title: lesson.title, group })
      }
      waiting = undefined
      yield* save({ title: lesson.title, group, phase: 'exercise' })
      const result = yield* exerciseFlow('lesson_suggest', { expected_lesson: lesson.title, group, apply: true },
        (title, observedGroup) => save({ title, group: observedGroup, phase: 'advance' }))
      if (!['advanced', 'completed'].includes(result.status)) {
        return pending('needs_review', result.message, { title: lesson.title, group })
      }
      visited.add(key)
      continue
    }

    if (!['playing', 'paused', 'media_ended'].includes(player.status)) return pending('needs_review', player.message, { title: lesson.title })
    if (waiting?.title === lesson.title) return pending('needs_review', '当前页面还未确认上一题组的操作。', { title: lesson.title })
    waiting = undefined
    yield* save({ title: lesson.title, phase: 'media' })
    const played = player.status === 'media_ended' ? player : yield* create({ tool: 'lesson_play', args: {
      expected_lesson: lesson.title, wait_seconds: Math.min(300, Math.max(30, player.duration - player.current + 15)),
    } })
    if (played.status === 'paused') return pending('paused', '播放已暂停，可从当前进度继续。', { title: lesson.title })
    if (played.status === 'playing' && played.current > player.current) return pending('continue', '当前课时正在播放，继续等待网站回执。', { title: lesson.title })
    if (played.status !== 'media_ended') return pending('needs_review', played.message, { title: lesson.title })
    let marked = false
    for (let attempt = 0; attempt < 4; attempt++) {
      const check = yield* readMenu()
      if (check.lessons?.some(row => row.title === lesson.title && row.status === '已完成')) { marked = true; break }
      yield* request('browser.wait', { ms: 500 })
    }
    if (!marked) return pending('needs_review', '播放已结束，网站还未标记课时完成。', { title: lesson.title })
  }
  return pending('continue', '已保存当前进度，可以继续后续课时。', lastTitle ? { title: lastTitle } : {})
}

export function* create({ tool, args = {}, resume }) {
  if (tool === 'lesson_study') return yield* studyCourse(resume)
  if (tool === 'lesson_outline' || tool === 'lesson_next') return yield* menuFlow(tool, args)
  if (['lesson_exercise', 'lesson_suggest', 'lesson_answer', 'lesson_review'].includes(tool)) return yield* exerciseFlow(tool, args)
  if (tool !== 'lesson_status' && tool !== 'lesson_play') throw new Error('未知的 U校园学习器工具')
  let page = yield* awaitPlayer()
  if (page.status) return report(page.status, '请从 U校园教程目录打开课时，再核对学习器。')
  if (!page.title) return report('loading', '学习器未显示可核对的课时标题。')
  if (args.expected_lesson && clean(args.expected_lesson) !== page.title) return report('lesson_changed', '当前课时和目标标题不一致。', { title: page.title })
  const visible = page.media.filter(node => node.visible)
  if (page.exercise) return report('exercise', '当前课时是练习，请按练习页处理。', { title: page.title })
  if (!visible.length) return report('not_media', '当前课时未找到可见播放器。', { title: page.title })
  if (visible.length !== 1) return report('ambiguous', '当前课时有多个可见播放器。', { title: page.title })
  const [node] = visible
  const id = node.attributes?.id || ''
  const selector = /^[a-zA-Z_][a-zA-Z0-9_-]{0,100}$/.test(id) ? `#${id}` : node.selector || (page.media.length === 1 ? mediaSelector : '')
  if (!selector) return report('ambiguous', '当前播放器无法唯一定位。', { title: page.title })

  const target = { document: page.document, selector }
  let state = yield* request('media.read', target)
  if (!state?.ok) return report('unavailable', '播放器状态暂不可读。', { title: page.title })
  if (tool === 'lesson_status' || state.ended) return show(stateOf(state), page.title, state)
  if (state.paused) {
    const notice = yield* dismissStudyNotice(page)
    if (notice.outcome) return notice.outcome
    page = notice.page
    const clicked = page.play.length === 1
      ? yield* request('document.click', { document: page.document, selector: playButton })
      : yield* request('media.play', target)
    if (!clicked?.ok) return report('play_failed', '播放请求未生效，请查看页面上的播放控件。', { title: page.title })
    state = yield* request('media.read', target)
    if (!state?.ok) return report('unavailable', '点击播放后暂时无法核对播放器。', { title: page.title })
    if (state.paused && !state.ended && page.play.length === 1) {
      yield* request('browser.wait', { ms: 500 })
      state = yield* request('media.read', target)
      if (!state?.ok) return report('unavailable', '点击播放后暂时无法核对播放器。', { title: page.title })
    }
  }
  let seconds = args.wait_seconds || 0
  while (seconds > 0 && !state.ended && !state.paused) {
    const interval = Math.min(seconds, 30)
    state = yield* request('media.wait', { ...target, until: 'ended', timeoutMs: interval * 1000 })
    if (!state?.ok || ['error', 'emptied', 'cancelled'].includes(state.event)) {
      return report('play_failed', '等待过程中播放器中断，请核对当前课时。', { title: page.title })
    }
    seconds -= interval
  }
  return show(stateOf(state), page.title, state)
}
