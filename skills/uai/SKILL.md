---
name: uai
description: U校园 AI 版的网页识别、导航与操作经验；使用 ZError 的通用浏览器、凭据隔离及编译运行包。
---

# U校园 AI 版

入口为 https://uai.unipus.cn/ ，当前官网标题为“U校园AI版5.0”。本包对应 AI 版，旧版 U校园使用其他入口，不能混用页面规则。

## 课程

- `browser_site_uai__courses` 返回在学教程和进度。传 `tutorial` 按唯一匹配打开详情。`opening` 时先核对目标教程。
- `browser_site_uai__course_outline` 读取目录与任务标记。切章使用回执的 `number` 作为 `chapter`。
- 教程详情点「继续学习」进入 `ucontent.unipus.cn`。用户要求完成整本教程时用 `browser_site_uai_learning__lesson_study` 连续学习；只播放当前课时时用 `browser_site_uai_learning__lesson_play`。
- 重启后优先从教程详情重新进入学习器。可保存教程详情入口，不要把学习器任务链接当作长期入口。
- 优先打开已核实的站内入口。专用工具无法识别页面时再使用 `browser_site_uai__inspect`。

## 登录

用户要求登录时，已在 U 校园主页并看到账户头像可直接调用 `browser_site_uai__login` 核验。未登录时打开 https://uai.unipus.cn/portal/sso/login，然后调用该工具。工具通过安全凭据登录，默认勾选页面协议。用户已授权该站登录并同意协议时直接调用，无需在对话里重复询问。用户要求跳过勾选时传 `accept_terms=false`，若协议尚未勾选，工具会返回 `terms_required` 并停在登录页。账号和密码通过安全凭据卡填写。收到 `credentials_rejected` 或用户要求重填时，传 `replace_credentials=true` 安全重填。

收到 `verification_required` 时，请用户在网页完成验证码或身份核验，然后再次调用工具。以工具返回 `logged_in` 作为成功依据。详细步骤见 [登录经验](references/login.md)。

## 退出登录

用户要求退出 U校园 AI 版时，在当前网站标签页调用 `browser_site_uai__logout`，参数为 `{}`。工具通过头像菜单退出，看到登录入口才返回 `logged_out`。返回 `already_logged_out` 表示页面原本就处于未登录状态。收到 `pending` 时，先核对网页状态。

退出操作可能跳转到外研在线统一认证站点。收到 `site_redirect` 或网站授权范围提示时，用 `browser_navigate` 回到 https://uai.unipus.cn/，再调用 `browser_site_uai__logout`，参数为 `{"verify_only":true}`。核验到 `loggedOut: true` 即可结束任务。

## 本地经验

可记录经过验证且可复用的课程、章节和作业入口网址，优先从已保存入口快捷打开。只保留长期稳定的站内地址；移除令牌、会话标识、签名、验证码等临时或敏感参数。不得保存密码、Cookie、个人学习记录、具体题目答案或临时 DOM 引用。

当前证据与适配边界见 [验证记录](references/verified.md)。
