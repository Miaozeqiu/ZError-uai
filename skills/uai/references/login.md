# 登录经验

- 未登录时直接打开 `https://uai.unipus.cn/portal/sso/login` 并使用密码登录。用户已登录时，官网导航栏会显示账户头像。
- `browser_site_uai__login` 使用宿主安全凭据卡和当前文档绑定的授权填写账号与密码。Agent 的工具参数和结果只包含流程状态。
- 提交登录时默认勾选页面协议，并取消网页的「记住我」。传 `accept_terms=false` 可关闭自动勾选。如果网站拒绝账号或密码，用 `replace_credentials=true` 重新打开安全卡。
- 验证码或身份核验由用户在网页上完成。完成后再次调用登录工具核对头像。
