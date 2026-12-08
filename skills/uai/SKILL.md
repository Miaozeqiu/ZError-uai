---
name: uai
description: U校园 AI 版的网页识别、导航与操作经验；使用 ZError 的通用浏览器、凭据隔离及编译运行包。
---

# U校园 AI 版

入口为 https://uai.unipus.cn/ ，当前官网标题为“U校园AI版5.0”。本包对应 AI 版，旧版 U校园使用其他入口，不能混用页面规则。

## 开始操作

1. 打开已保存并核实的站内入口，或打开官网。
2. 调用 `browser_site_uai__inspect` 读取当前授权文档中的标题、导航和按钮。工具只读，不会登录、提交作业或宣称任务完成。
3. 根据当前真实页面及用户目标继续使用通用浏览器工具。尚未验证的页面结构不得假定已有专用工具支持。

## 登录

用户要求登录时，已在 U 校园主页并看到账户头像可直接调用 `browser_site_uai__login` 核验。未登录时打开 https://uai.unipus.cn/portal/sso/login，然后调用该工具。工具通过安全凭据登录，默认勾选页面协议。用户要求跳过勾选时传 `accept_terms=false`，若协议尚未勾选，工具会返回 `terms_required` 并停在登录页。账号和密码通过安全凭据卡填写。收到 `credentials_rejected` 或用户要求重填时，传 `replace_credentials=true` 安全重填。

收到 `verification_required` 时，请用户在网页完成验证码或身份核验，然后再次调用工具。以工具返回 `logged_in` 作为成功依据。详细步骤见 [登录经验](references/login.md)。

## 退出登录

用户要求退出 U校园 AI 版时，在当前网站标签页调用 `browser_site_uai__logout`，参数为 `{}`。工具通过头像菜单退出，看到登录入口才返回 `logged_out`。返回 `already_logged_out` 表示页面原本就处于未登录状态。收到 `pending` 时，先核对网页状态。

退出操作可能跳转到外研在线统一认证站点。收到 `site_redirect` 或网站授权范围提示时，用 `browser_navigate` 回到 https://uai.unipus.cn/，再调用 `browser_site_uai__logout`，参数为 `{"verify_only":true}`。核验到 `loggedOut: true` 即可结束任务。

## 学习页面

课程、章节、题目、媒体及完成标记的专用流程尚待验证。

## 本地经验

可记录经过验证且可复用的课程、章节和作业入口网址，优先从已保存入口快捷打开。只保留长期稳定的站内地址；移除令牌、会话标识、签名、验证码等临时或敏感参数。不得保存密码、Cookie、个人学习记录、具体题目答案或临时 DOM 引用。

当前证据与适配边界见 [验证记录](references/verified.md)。
