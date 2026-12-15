---
name: uai-learning
description: U校园 AI 版学习器的媒体播放、练习作答、复核和持续续课。
---

# U校园 AI 版学习器

从 U校园教程的「继续学习」或目录任务进入学习器。当前课时由页面面包屑确认。路由中的任务参数由网站生成，保留当前标签即可。

- 用户要求完成整本教程时，调用 `browser_site_uai_learning__lesson_study`。它串起播放、听力转写、答题复核和续课。继续已保存的教程时，使用 `browser_workflows` 恢复；若回执为 `continue`，沿用同一检查点继续处理。
- 仅核对课时或播放状态时调用 `browser_site_uai_learning__lesson_status`。
- 用户要求继续学习视频或音频时，调用 `browser_site_uai_learning__lesson_play`。指定课时时传 `expected_lesson` 核对标题。要等待结束时，将 `wait_seconds` 设为剩余时长加少量缓冲，最多 3600 秒。工具在宿主内等待媒体事件，期间无需调用模型。
- 学习器可能先显示本单元的学习时间和必修要求。工具会关闭经核实的无限时提示。收到 `notice_required` 时查看实际提示再决定下一步。
- `media_ended` 后调用 `browser_site_uai_learning__lesson_outline`，传 `current_only=true` 核对网站的完成标记。需要继续时，直接调用 `browser_site_uai_learning__lesson_next` 并传当前标题。它会先核对当前课时已完成，然后跳过已完成课时并打开下一节。收到 `selected` 后，用回执的 `next` 作为 `expected_lesson` 调用播放工具。
- `exercise` 表示已识别练习页。用 `browser_site_uai_learning__lesson_exercise` 获取当前材料组的题干和选项。需要原文时传 `include_material=true`。若 `material_truncated=true`，用只读网页工具读取当前页 `.question-common-abs-material` 的完整可见文本。`not_media` 表示还需检查任务类型。进度未知或网站标记尚未更新时，保留当前课时供核对。
- 完成练习时，对当前题组用 `lesson_suggest` 生成候选答案。按 `lesson_exercise` 回执提供题组标识。工具自动读取较长的阅读原文，并按页面顺序在本机转写听力材料及题干。收到 `image_required=true` 时，用截图核对当前题图，再将实际观察到的内容传给 `image_context`。
- 用户要求完成练习且材料齐全时，给 `lesson_suggest` 传 `apply=true`，一次生成、填写、复核并推进题组。已有答案时用 `lesson_answer`，单选与选词填空传 `label`，写作、翻译或段落匹配传 `text`。需要继续时传 `advance=true`。网站的首次得分提示仅在已核对本组答案后确认。
- 题组共用一组词库时，`lesson_exercise` 用 `shared_options` 返回词库，每道题的 `selected` 保留网页已选字母。
- `advanced` 后继续读新题组。`completed` 后用 `lesson_next` 打开下一未完成课时。执行范围是整本教程时传 `from_start=true`，覆盖前面遗漏的课时。需要核对时使用 `lesson_review` 或 `lesson_outline`。
