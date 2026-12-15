const text = { type: 'string' }
const seconds = { type: 'integer', minimum: 0, maximum: 100000 }
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const playback = object({
  status: { type: 'string', enum: ['wrong_page', 'page_changed', 'unavailable', 'loading', 'lesson_changed', 'not_media', 'exercise', 'ambiguous', 'notice_required', 'paused', 'playing', 'play_failed', 'media_ended'] },
  message: text, title: text, current: seconds, duration: seconds,
}, ['status', 'message'])
const reads = ['document.list', 'document.query', 'browser.wait', 'media.read']
const progress = { type: 'string', enum: ['已完成', '未完成', '未知'] }
const menu = object({
  status: { type: 'string', enum: ['wrong_page', 'page_changed', 'unavailable', 'observed', 'lesson_changed', 'completion_pending', 'no_next', 'selected', 'opening'] },
  message: text, title: text, next: text, progress, truncated: { type: 'boolean' },
  lessons: { type: 'array', items: object({ title: text, status: progress }, ['title', 'status']), maxItems: 60 },
}, ['status', 'message'])
const choice = object({ label: text, text, selected: { type: 'boolean' } }, ['label', 'text'])
const question = object({
  number: { type: 'integer', minimum: 1 }, stem: text, options: { type: 'array', items: choice, maxItems: 26 },
  kind: { type: 'string', enum: ['text', 'match'] }, filled: { type: 'boolean' }, selected: { type: 'array', items: text, maxItems: 26 },
}, ['number', 'stem', 'options'])
const exercise = object({
  status: { type: 'string', enum: ['wrong_page', 'page_changed', 'unavailable', 'loading', 'lesson_changed', 'not_exercise', 'notice_required', 'observed'] },
  message: text, title: text, questions: { type: 'array', items: question, maxItems: 12 },
  shared_options: { type: 'array', items: choice, maxItems: 26 },
  group: text, audio: { type: 'array', items: text, maxItems: 13 }, material: text,
  question_count: { type: 'integer', minimum: 1, maximum: 12 }, material_length: { type: 'integer', minimum: 0, maximum: 2048 },
  material_truncated: { type: 'boolean' }, image_required: { type: 'boolean' }, truncated: { type: 'boolean' },
}, ['status', 'message'])
const questionNumber = { type: 'integer', minimum: 1 }
const answer = object({ number: questionNumber, label: { type: 'string', enum: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'] },
  text: { type: 'string', description: '段落匹配填一个大写字母，其他文本题填最多 1000 字符的正文。和 label 二选一。' },
}, ['number'])
const exerciseReceipt = object({
  status: { type: 'string', enum: ['wrong_page', 'page_changed', 'unavailable', 'loading', 'lesson_changed', 'not_exercise', 'notice_required', 'verified', 'group_changed', 'material_required', 'answer_unavailable', 'suggested', 'invalid_answers', 'selection_mismatch', 'selected_answers', 'action_required', 'advanced', 'completed', 'awaiting_receipt'] },
  message: text, title: text, next: text, group: text, progress,
  answers: { type: 'array', maxItems: 12, items: object({ number: questionNumber, selected: { type: 'array', items: text, maxItems: 12 },
    text, filled: { type: 'boolean' } }, ['number', 'selected']) },
}, ['status', 'message'])

export const tools = [{
  name: 'lesson_status',
  description: '只读取 U校园学习器中当前课时标题与播放器时间，不改变课程状态。',
  parameters: object({}), result: playback, commands: reads,
}, {
  name: 'lesson_play',
  description: '通过真实播放器开始或继续当前课时，已经播放时不重播。可在宿主内等待媒体结束；结束后仍要核对网站任务标记。',
  parameters: object({
    expected_lesson: { type: 'string', description: '已核实的完整课时标题。当前课时不匹配时停止。' },
    wait_seconds: { type: 'integer', minimum: 0, maximum: 3600, description: '播放后在宿主内等待媒体结束的上限，默认立即返回。' },
  }),
  result: playback, commands: [...reads, 'document.click', 'media.play', 'media.wait'],
}, {
  name: 'lesson_outline',
  description: '读取当前学习器中的课时目录和网站标记，核对当前课时是否已完成。',
  parameters: object({ current_only: { type: 'boolean', description: '仅返回当前课时的标题和完成标记。' } }),
  result: menu, commands: ['document.list', 'document.query'],
}, {
  name: 'lesson_next',
  description: '核对当前课时已由网站标记完成后，跳过已完成课时，打开下一项明确未完成的课时并核对标题。',
  parameters: object({ expected_lesson: { type: 'string', description: '必须与当前课时的完整标题一致。' }, from_start: { type: 'boolean', description: '在整本教程中选择第一项未完成课时。' } }, ['expected_lesson']),
  result: menu, commands: ['document.list', 'document.query', 'document.click', 'browser.wait'],
}, {
  name: 'lesson_exercise',
  description: '读取当前练习材料组的题干、选项和文本题位置。可关闭已核实的无限时学习提示。',
  parameters: object({
    expected_lesson: { type: 'string', description: '已核实的完整课时标题。' },
    include_material: { type: 'boolean', description: '需要阅读原文时附带可见材料。' },
    metadata_only: { type: 'boolean', description: '由工具生成答案时，仅返回题组标识、题数及所缺材料。' },
  }),
  result: exercise, commands: ['document.list', 'document.query', 'document.click', 'browser.wait'],
}, {
  name: 'lesson_suggest',
  description: '读取当前题组材料并在本机转写听力，再生成候选答案。看图题需提供实际图片内容。apply=true 在同一次调用内填写、复核和继续。',
  parameters: object({ expected_lesson: text, group: text, material: text, transcript: text,
    image_context: { type: 'string', description: '仅在需要图片时提供对当前题组实际图片内容的描述。' },
    apply: { type: 'boolean', description: '根据已生成的答案填写复核，再使用站内下一题或提交控件。' },
  }, ['expected_lesson', 'group']),
  result: exerciseReceipt, commands: ['document.list', 'document.query', 'document.edit', 'document.compare', 'document.click', 'browser.wait', 'media.transcribe', 'model.generate'],
}, {
  name: 'lesson_answer',
  description: '在已核对的题组中填写选项或文本答案并逐题复核。advance=true 时执行网站的下一题或提交，并验证进度。',
  parameters: object({
    expected_lesson: text,
    group: { type: 'string', description: 'lesson_exercise 读取本组得到的题组标识。' },
    answers: { type: 'array', items: answer, minItems: 1, maxItems: 12 },
    advance: { type: 'boolean', description: '选项复核通过后，使用明确的下一题或提交控件。' },
  }, ['expected_lesson', 'group', 'answers']),
  result: exerciseReceipt, commands: ['document.list', 'document.query', 'document.edit', 'document.compare', 'document.click', 'browser.wait'],
}, {
  name: 'lesson_review',
  description: '复核当前练习显示的已选选项、文本填写状态和课时完成标记。',
  parameters: object({ expected_lesson: text }, ['expected_lesson']),
  result: exerciseReceipt, commands: ['document.list', 'document.query', 'browser.wait'],
}, {
  name: 'lesson_study',
  description: '用户要求完成当前整本教程时使用。自动播放、转写、作答并核对网站进度，能从已保存的课时检查点恢复。',
  parameters: object({}),
  result: object({ status: { type: 'string', enum: ['completed', 'continue', 'paused', 'needs_review'] }, message: text,
    title: text, group: text, lessons: { type: 'integer', minimum: 1, maximum: 60 }, workflowPending: { type: 'boolean' }, workflowContinue: { type: 'boolean' },
  }, ['status', 'message', 'workflowPending']),
  commands: [...reads, 'document.click', 'document.edit', 'document.compare', 'media.play', 'media.wait', 'media.transcribe', 'model.generate', 'workflow.checkpoint'],
}]
