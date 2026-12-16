---
name: uai-learning
description: U校园 AI 版学习器的媒体播放、练习作答、复核和持续续课。
---

# U校园 AI 版学习器

从 U校园教程的「继续学习」或目录任务进入学习器。当前课时由页面面包屑确认。路由中的任务参数由网站生成，保留当前标签即可。

恢复时先核对原标签和课时。原标签已关闭时，从 U校园 AI 版教程详情重新点「继续学习」，不要拼接课时地址。后台窗口可能暂停学习提示的退出动画，不要重复点击已关闭的提示。先核对教程名称和目录，再从首个未完成课时继续。原流程停在提交或发帖时，先核对该题组的提交记录或本账号帖子，避免重复操作。

同一教程内沿用用户已给出的讨论、练习提交和自评选择，不要每课重复询问。恢复已保存流程时直接沿用原参数。检查点的 `submission_labels` 表示宿主已为该流程保存自动提交范围，仍要核对网站实际回执。

作品题优先读取整本流程回执中的 `upload`，也可用 `lesson_exercise(metadata_only=true)` 复核。按 `section` 和 `task` 定位题目，`kind=recording` 表示要求录音。只有 `state=empty` 时才选择附件。`unverified` 表示上传未核实或有多个附件，不重复上传。`uploaded` 表示网站已标记一个文件上传完成，核实文件名后用 `lesson_submit_work` 传入 `expected_lesson`、`expected_section`、`expected_task` 和 `file_name` 提交。备注不能代替附件。自学模拟录音应清楚标注，不能称为真实受访者录音。确认提交时间和已作答题数后，以课程目录为准判断课时是否完成。

- 用户要求完成整本教程时，在学习器内调用一次 `browser_site_uai_learning__lesson_study`。通常传 `{}`。用户明确指定自评统一选 Got it 时加入 `"self_assessment":"got_it"`，明确授权以其账号发布课程讨论时加入 `"discussion":"post"`。宿主从首项未完成任务开始，串起播放、转写、作答、复核和续课。继续已保存的教程时，用 `browser_workflows` 恢复同一检查点。只有回执为 `completed` 才说明网站已标记整本教程完成。
- 只填写当前自评时，在用户明确选择 Got it 后，调用 `browser_site_uai_learning__lesson_assessment`，传工具核对的完整 `expected_lesson` 和 `choice="got_it"`。网站可能在第一项勾选后就给课时标记完成，工具仍会逐项核对。
- 同一课时可有多组同名讨论。按分组和子任务分别核对本账号发帖。单独处理已授权的讨论时，调用 `lesson_discussion`，传完整 `expected_lesson`、`expected_task` 和 `discussion="post"`，有分组时传 `expected_section`（例如 After you listen）。`posted` 只确认当前讨论，整课完成以课程目录为准。
- 整本进度用 `lesson_outline(summary_only=true)` 一次获得总数、完成数、剩余数和首项未完成课时。未知状态计入剩余，不跳过。只查当前课时传 `current_only=true`。仅在需要逐项清单时翻页。查播放状态时调用 `lesson_status`。
- `recording_kind=spoken_response` 是开放口语题，不能按示范跟读处理。用 `lesson_exercise(include_material=true)` 读取题目和时限，或将已核对的 `group` 和 `expected_lesson` 交给 `lesson_suggest` 生成一次口语练习示例。已有示例时复用，避免重复调用模型。
- 整本流程只播放缺项的示范，按 `recording_count` 和 `missing_recordings` 报告需录制或复核的序号。开发测试时在对应回放 audio 元素上加 `zerror-demo-recording` 类，该项按缺录处理。整本流程保存检查点后会排除已标记的同一录音。没有标记时，不能凭回放时长判断录音来源。
- 录音没有变化时无需重复读题或恢复流程。录完后从原检查点继续，工具会核对课时、网址、题干及回放，避免同一网址下切题后误提交。
- 配音末句自动暂停、片尾剩余不超过半秒时，`lesson_submit_recordings` 会续播片尾并重新读取视频结束状态。未确认自然结束时保留原录音，不重复录制或提交。
- 跟读题用 `lesson_exercise` 核对回放。收到 `recording_required` 时按 `missing_recordings` 定位缺录项，序号从 1 开始。录完后将当前序号传给 `wait_for_recording`，宿主会等待回放并复查题组。尚未出现回放时避免重复录制。
- 跟读页用 `lesson_play` 传入已核实的 `expected_lesson` 和 `originals=true`，由宿主顺序播放课件原音一次，无需本地合成或逐句调用模型。核对 `originals_played` 和 `media_ended` 后用 `lesson_exercise` 检查录音回放。听完示范不能代替录音回执。
- `recording_ready` 只表示录音可以回放。整本任务恢复时，`lesson_study` 重新核对原题组和回放状态，再提交并核对网站回执。提交中断时保留检查点，不重复点击。
- 单独提交当前自学录音组时用 `lesson_submit_recordings`，传完整的课时、分组、任务名和条数。本人录音用 `own_recording`。仅在用户指定的个人自学练习中，课件示范跟读用 `course_sample`，合成的开放口语示例用 `practice_speech`。保留音频来源，示例的评测结果不能代表学习者本人。
- 整本流程逐项核对课时末尾的 Talk with AI。页面明确显示仅支持 App 时记录该项并继续。用户要求等待手机端完成时传 `pause_on_app=true`。目录仍按网站原始标记统计，恢复时使用原检查点，避免回到已经核对的 App 项。
- 仅在用户允许时传 `skip_surveys=true`，逐项核对缺少的同学采访录音或调查笔记，以及依赖这些资料的分析和展示。不要合成受访者材料或代选展示确认项。未授权、已有草稿或附件状态不明时原位暂停。
- 用户允许跳过上传作品时，为本次整本流程传 `skip_uploads=true`。暂留明确要求上传作品、录音等文件且没有附件和草稿的题目。先继续当前课时的后续任务，核对到末项后才换课时。不要为这些题制作附件、填写备注或空交。网页内录音和普通文本题照常处理。已有附件、草稿或上传状态不明时停下核对。
- `desktop_complete` 表示当前仅余保留的课时。`upload_tasks`、`upload_lessons` 报告待上传题数和课时名，`app_only_tasks`、`app_lessons` 和 `survey_tasks`、`survey_lessons` 分别报告手机端和采访任务数、课时名，均不计为网站完成。`app_required=true` 且 `needs_review` 时保留原位，不重复读取空页面。
- 用户要求继续学习视频或音频时，调用 `browser_site_uai_learning__lesson_play`。指定课时时传 `expected_lesson` 核对标题。要等待结束时，将 `wait_seconds` 设为剩余时长加少量缓冲，最多 3600 秒。工具在宿主内等待媒体事件，期间无需调用模型。
- 学习器可能先显示本单元的学习时间和必修要求。工具会关闭经核实的无限时提示。收到 `notice_required` 时查看实际提示再决定下一步。
- 同一课时有视频和练习时，先等 `lesson_play` 返回 `media_ended`，再读取题组并作答。收到 `video_required` 时，先核对播放器。只含媒体的课时在 `media_ended` 后调用 `lesson_outline(current_only=true)` 核对网站完成标记。
- 浏览整份目录时，回执的 `next_offset` 可作为下一页的 `offset`。续课时把回执里的完整课时标题传给 `lesson_next`。前序课时未得到网站完成回执时留在原处核对，讨论帖已发但完成标记尚未更新也属于未完成。查看到更早的待处理课时时，可用 `from_start=true` 回到首项未完成课时。
- `exercise` 表示已识别练习页。用 `browser_site_uai_learning__lesson_exercise` 获取当前材料组的题干和选项。需要原文时传 `include_material=true`。若 `material_truncated=true`，用只读网页工具读取当前页 `.question-common-abs-material` 的完整可见文本。`not_media` 表示还需检查任务类型。进度未知或网站标记尚未更新时，保留当前课时供核对。
- 完成练习时，对当前题组用 `lesson_suggest` 生成候选答案。按 `lesson_exercise` 回执提供题组标识。工具自动读取较长的阅读原文，并按页面顺序在本机转写听力材料及题干。收到 `image_required=true` 时，用截图核对当前题图，再将实际观察到的内容传给 `image_context`。
- 用户要求完成练习且材料齐全时，给 `lesson_suggest` 传 `apply=true`，一次生成、填写、复核并推进题组。已有答案时用 `lesson_answer`，单选与选词填空传 `label`，多选题传完整的 `labels` 字母数组，写作、翻译或段落匹配传 `text`。需要继续时传 `advance=true`。网站的首次得分提示仅在已核对本组答案后确认。
- `submitted` 表示当前练习已有提交时间和继续学习入口。按顺序核对本分组的剩余子任务和后续分组，整本流程会在宿主中推进。未核对到本组回执时先查页面，避免重复提交。
- 题组共用一组词库时，`lesson_exercise` 用 `shared_options` 返回词库，每道题的 `selected` 保留网页已选字母。
- `sequence=true` 是图片或文字配对排序题。有视频时先播完，对照画面、左侧题干和转写核实选项。视频可能包含题目未列出的片段。通过页面拖动右侧文本，重新读取每行的 `selected`，再将各行预期字母传给 `lesson_answer`，顺序不符不会提交。
- `advanced` 后继续读新题组。`completed` 后用 `lesson_next` 打开下一未完成课时。执行范围是整本教程时传 `from_start=true`，覆盖前面遗漏的课时。需要核对时使用 `lesson_review` 或 `lesson_outline`。
