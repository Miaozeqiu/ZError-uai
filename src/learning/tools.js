import { questionLimit } from './limits.js'

const text = { type: 'string' }
const seconds = { type: 'integer', minimum: 0, maximum: 100000 }
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const playback = object({
  status: { type: 'string', enum: ['wrong_page', 'page_changed', 'unavailable', 'loading', 'lesson_changed', 'not_media', 'exercise', 'ambiguous', 'notice_required', 'paused', 'playing', 'play_failed', 'media_ended'] },
  message: text, title: text, current: seconds, duration: seconds, originals_played: { type: 'integer', minimum: 0, maximum: 16 },
}, ['status', 'message'])
const reads = ['document.list', 'document.query', 'browser.wait', 'media.read']
const progress = { type: 'string', enum: ['已完成', '未完成', '未知'] }
const menu = object({
  status: { type: 'string', enum: ['wrong_page', 'page_changed', 'unavailable', 'observed', 'lesson_changed', 'completion_pending', 'notice_required', 'no_next', 'selected', 'opening'] },
  message: text, title: text, next: text, progress, truncated: { type: 'boolean' },
  completed: { type: 'integer', minimum: 0, maximum: 640 }, remaining: { type: 'integer', minimum: 0, maximum: 640 },
  unknown: { type: 'integer', minimum: 0, maximum: 640 }, first_pending: text,
  total: { type: 'integer', minimum: 1, maximum: 640 }, next_offset: { type: 'integer', minimum: 1, maximum: 639 },
  lessons: { type: 'array', items: object({ title: text, status: progress }, ['title', 'status']), maxItems: 60 },
}, ['status', 'message'])
const choice = object({ label: text, text, selected: { type: 'boolean' } }, ['label', 'text'])
const question = object({
  multiple: { type: 'boolean' },
  number: { type: 'integer', minimum: 1 }, stem: text, options: { type: 'array', items: choice, maxItems: 26 },
  kind: { type: 'string', enum: ['text', 'match'] }, filled: { type: 'boolean' }, selected: { type: 'array', items: text, maxItems: 26 },
}, ['number', 'stem', 'options'])
const recording = {
  recording_kind: { type: 'string', enum: ['spoken_response', 'dubbing'] },
  time_limit_seconds: { type: 'integer', minimum: 1, maximum: 5999 },
  speaking_prompt: text,
  recording_count: { type: 'integer', minimum: 1, maximum: 16 },
  missing_recordings: { type: 'array', maxItems: 16, items: { type: 'integer', minimum: 1, maximum: 16 } },
  reading_prompts: { type: 'array', maxItems: 16, items: text },
}
const upload = object({
  section: text, task: text, kind: { type: 'string', enum: ['recording', 'work'] },
  state: { type: 'string', enum: ['empty', 'unverified', 'uploaded'] }, count: { type: 'integer', minimum: 0, maximum: 10 },
}, ['section', 'task', 'kind', 'state', 'count'])
const exercise = object({
  ...recording, upload,
  instructions: text, sequence: { type: 'boolean' },
  status: { type: 'string', enum: ['wrong_page', 'page_changed', 'unavailable', 'loading', 'lesson_changed', 'not_exercise', 'notice_required', 'video_required', 'recording_required', 'recording_ready', 'observed'] },
  message: text, title: text, questions: { type: 'array', items: question, maxItems: questionLimit },
  shared_options: { type: 'array', items: choice, maxItems: 26 },
  group: text, audio: { type: 'array', items: text, maxItems: 13 }, material: text,
  question_count: { type: 'integer', minimum: 1, maximum: questionLimit }, material_length: { type: 'integer', minimum: 0, maximum: 2048 },
  material_truncated: { type: 'boolean' }, image_required: { type: 'boolean' }, truncated: { type: 'boolean' },
}, ['status', 'message'])
const questionNumber = { type: 'integer', minimum: 1 }
const answer = object({ number: questionNumber, label: { type: 'string', enum: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'] },
  labels: { type: 'array', items: { type: 'string', enum: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'] }, minItems: 1, maxItems: 26, description: '多选题所有选项字母，不能与 label 或 text 同时使用。' },
  text: { type: 'string', description: '段落匹配填一个大写字母，作品题最多 500 字符，其他文本题最多 1000 字符。和 label 二选一。' },
}, ['number'])
const exerciseReceipt = object({
  ...recording, upload,
  status: { type: 'string', enum: ['wrong_page', 'page_changed', 'unavailable', 'loading', 'lesson_changed', 'not_exercise', 'notice_required', 'video_required', 'recording_required', 'recording_ready', 'verified', 'group_changed', 'material_required', 'answer_unavailable', 'suggested', 'invalid_answers', 'selection_mismatch', 'selected_answers', 'action_required', 'advanced', 'submitted', 'completed', 'awaiting_receipt'] },
  message: text, title: text, next: text, group: text, progress,
  answers: { type: 'array', maxItems: questionLimit, items: object({ number: questionNumber, selected: { type: 'array', items: text, maxItems: 26 },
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
    originals: { type: 'boolean', description: '跟读页设为 true，按顺序播放每条课件原音并等待结束。已播完的跳过，无需另传 wait_seconds。' },
  }),
  result: playback, commands: [...reads, 'document.click', 'media.play', 'media.wait'],
}, {
  name: 'lesson_outline',
  description: '读取当前学习器中的课时目录和网站标记，核对当前课时是否已完成。',
  parameters: object({
    current_only: { type: 'boolean', description: '仅返回当前课时的标题和完成标记。' },
    summary_only: { type: 'boolean', description: '查询整本进度时单独传 true。仅返回总数、已完成、剩余、未知和第一项未完成课时，无需翻页。' },
    offset: { type: 'integer', minimum: 0, maximum: 639, description: '翻页时使用上次回执的 next_offset。' },
  }),
  result: menu, commands: ['document.list', 'document.query'],
}, {
  name: 'lesson_next',
  description: '核对当前课时和此前课时的完成标记，再打开下一项。若有更早的课时未确认完成，用 from_start=true 返回首项未完成课时。',
  parameters: object({ expected_lesson: { type: 'string', description: '必须与当前课时的完整标题一致。' }, from_start: { type: 'boolean', description: '在整本教程中选择第一项未完成课时。' } }, ['expected_lesson']),
  result: menu, commands: ['document.list', 'document.query', 'document.click', 'browser.wait'],
}, {
  name: 'lesson_exercise',
  description: '读取题组和回放缺项。include_material=true 时附跟读原文或开放口语题目。开放口语返回 spoken_response 和作答时限。视频先等 lesson_play 返回 media_ended。',
  parameters: object({
    expected_lesson: { type: 'string', description: '已核实的完整课时标题。' },
    include_material: { type: 'boolean', description: '需要阅读原文时附带可见材料。' },
    wait_for_recording: { type: 'integer', minimum: 1, maximum: 16, description: '录制后传入从 1 开始的序号，宿主最多等约 30 秒再核对回放，已有回放立即返回。' },
    metadata_only: { type: 'boolean', description: '由工具生成答案时，仅返回题组标识、题数及所缺材料。' },
  }),
  result: exercise, commands: [...reads, 'document.click'],
}, {
  name: 'lesson_suggest',
  description: '按题组材料生成候选答案，听力在本机转写，看图题需提供实际图片内容。apply=true 可填写、复核和继续。开放口语仅生成练习示例。',
  parameters: object({ expected_lesson: text, group: text, material: text, transcript: text,
    image_context: { type: 'string', description: '仅在需要图片时提供对当前题组实际图片内容的描述。' },
    apply: { type: 'boolean', description: '根据已生成的答案填写复核，再使用站内下一题或提交控件。' },
  }, ['expected_lesson', 'group']),
  result: exerciseReceipt, commands: [...reads, 'document.edit', 'document.compare', 'document.click', 'media.transcribe', 'model.generate'],
}, {
  name: 'lesson_answer',
  description: '在已核对的题组中填写选项或文本答案并逐题复核。advance=true 时执行网站的下一题或提交，并验证进度。',
  parameters: object({
    expected_lesson: text,
    group: { type: 'string', description: 'lesson_exercise 读取本组得到的题组标识。' },
    answers: { type: 'array', items: answer, minItems: 1, maxItems: questionLimit },
    advance: { type: 'boolean', description: '选项复核通过后，使用明确的下一题或提交控件。' },
  }, ['expected_lesson', 'group', 'answers']),
  result: exerciseReceipt, commands: [...reads, 'document.edit', 'document.compare', 'document.click'],
}, {
  name: 'lesson_review',
  description: '复核当前练习显示的已选选项、文本填写状态和课时完成标记。',
  parameters: object({ expected_lesson: text }, ['expected_lesson']),
  result: exerciseReceipt, commands: ['document.list', 'document.query', 'browser.wait'],
}, {
  name: 'lesson_assessment',
  description: '仅在用户明确选择 Got it 时，逐项勾选当前课时的已掌握自评，并核对页面及课时完成标记。',
  parameters: object({
    expected_lesson: { type: 'string', description: '与学习器回执完全一致的当前课时标题。' },
    choice: { type: 'string', enum: ['got_it'], description: '用户明确选定的已掌握。' },
  }, ['expected_lesson', 'choice']),
  result: object({
    status: { type: 'string', enum: ['completed', 'unavailable', 'notice_required', 'page_changed'] }, message: text, title: text, progress,
  }, ['status', 'message']),
  commands: ['document.list', 'document.query', 'document.edit', 'document.click', 'browser.wait'],
}, {
  name: 'lesson_discussion',
  description: '经用户明确授权，在当前指定讨论子任务中发帖并核对回执。核对课时标题与当前讨论页签。有本人发帖时复用已有回执。课时完成以目录为准。',
  parameters: object({
    expected_lesson: { type: 'string', description: '学习器目录中已核实的完整课时标题。' },
    expected_task: { type: 'string', description: '当前选中的讨论子任务标题，例如 Discussion 2。' },
    expected_section: { type: 'string', description: '同一课时分组中的讨论可能同名，传当前分组标题，例如 After you listen。' },
    discussion: { type: 'string', enum: ['post'], description: '用户明确允许以其账号发布课程讨论时传 post。' },
  }, ['expected_lesson', 'expected_task', 'discussion']),
  result: object({
    status: { type: 'string', enum: ['posted', 'needs_review'] }, message: text, title: text, task: text, workflowPending: { type: 'boolean' },
  }, ['status', 'message', 'title', 'task', 'workflowPending']),
  commands: [...reads, 'document.click', 'document.fill', 'document.compare', 'model.generate', 'workflow.checkpoint'],
}, {
  name: 'lesson_submit_work',
  description: '提交当前作品题里已经上传成功的一个文件，验证文件名和题组，检查提交回执。不会从本地选取文件。若上传的是自学模拟材料，应在作品中明确标注来源。',
  parameters: object({ expected_lesson: text, expected_section: text, expected_task: text, file_name: text },
    ['expected_lesson', 'expected_section', 'expected_task', 'file_name']),
  result: object({ status: { type: 'string', enum: ['submitted','needs_review'] }, message: text, title: text, task: text,
    workflowPending: { type: 'boolean' } }, ['status','message','workflowPending']),
  commands: [...reads, 'document.click', 'workflow.checkpoint'],
}, {
  name: 'lesson_submit_recordings',
  description: '仅提交当前已录完并可回放的一组自学练习。指定课时、分组、任务、条数和实际音频来源，核对网页回执。使用课件原音或合成示例需用户明确指定自学用途，不能作为本人发音表现。',
  parameters: object({
    expected_lesson: text, expected_section: text, expected_task: text, count: recording.recording_count,
    source: { type: 'string', enum: ['own_recording', 'course_sample', 'practice_speech'], description: '本人录音、课件原音或开放口语合成示例。' },
  }, ['expected_lesson','expected_section','expected_task','count','source']),
  result: object({ status: { type:'string', enum:['submitted','needs_review'] }, message:text, source:text, title:text, task:text,
    workflowPending: { type:'boolean' } }, ['status','message','workflowPending']),
  commands: [...reads, 'document.click', 'media.play', 'media.wait', 'workflow.checkpoint'],
}, {
  name: 'lesson_study',
  description: '整本按目录顺序处理，先播完视频再答题。核对课时完成状态，单独记录仅限 App 和用户允许暂留的上传、采访任务，支持检查点恢复。',
  parameters: object({
    pause_on_app: { type: 'boolean', description: '用户要求手机端任务也必须完成后再续课时设为 true。' },
    skip_uploads: { type: 'boolean', description: '仅在用户允许时设为 true。暂留必传文件且没有附件和草稿的作品题，继续后续任务，不计入已完成。' },
    skip_surveys: { type: 'boolean', description: '仅在用户允许时，暂留缺少真实采访录音或同学调查记录的任务及其直接依赖的汇报，不计入完成。' },
    self_assessment: { type: 'string', enum: ['got_it'], description: '仅在用户明确要求自评统一选择 Got it 时传入。' },
    discussion: { type: 'string', enum: ['post'], description: '仅在用户明确允许以其账号发布课程讨论时传入。' },
  }),
  result: object({ status: { type: 'string', enum: ['completed', 'desktop_complete', 'continue', 'paused', 'needs_review'] }, message: text,
    upload, app_only_tasks: { type: 'integer', minimum: 1 }, app_lessons: { type: 'array', items: text, maxItems: 640 },
    survey_tasks: { type: 'integer', minimum: 1 }, survey_lessons: { type: 'array', items: text, maxItems: 640 },
    upload_tasks: { type: 'integer', minimum: 1 }, upload_lessons: { type: 'array', items: text, maxItems: 640 },
    title: text, group: text, task: text, app_required: { type: 'boolean' }, lessons: { type: 'integer', minimum: 1, maximum: 640 },
    recording_count: recording.recording_count, missing_recordings: recording.missing_recordings,
    recording_kind: recording.recording_kind, time_limit_seconds: recording.time_limit_seconds,
    remaining: { type: 'integer', minimum: 1, maximum: 640 }, workflowPending: { type: 'boolean' }, workflowContinue: { type: 'boolean' },
  }, ['status', 'message', 'workflowPending']),
  commands: [...reads, 'document.click', 'document.fill', 'document.edit', 'document.compare', 'media.play', 'media.wait', 'media.transcribe', 'model.generate', 'workflow.checkpoint'],
}]
