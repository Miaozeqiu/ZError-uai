# ZError · U校园 AI 版经验仓库

面向 https://uai.unipus.cn/ 的独立网站经验与编译运行包。采用 ZError 通用宿主 API 2，页面规则及后续工作流均保存在本仓库。

仓库提供两个按域名授权的经验包。`uai` 提供登录、退出、教程选择和章节目录读取。`uai-learning` 核对课时、播放媒体并在宿主内等待事件。它可以根据网站标记确认完成情况，跳过已完成的课时并打开下一节。

练习工具支持按材料组读题、生成单选及文本答案、填写后复核和提交。每次填写都绑定当前课时和题组，继续下一节前核对网站完成标记。看图题使用已观察到的实际题图内容。

## 本地开发

使用 Node.js 24 或更新版本：

```sh
npm ci
npm test
npm run dev
# 在另一终端启动学习器经验服务
npm run dev:learning
```

课程和学习器的经验 HTTP 地址分别为 `http://127.0.0.1:8819/experience.json` 和 `http://127.0.0.1:8821/experience.json`。服务仅监听本机，支持 ETag。运行包源码变化后自动重新编译，经验文档按请求读取。可用 `ZERROR_SCRIPT_PORT` 修改端口。客户端校验完整快照后启用新版本，正在执行的工具保持原版本。

## 编译与导入

```sh
npm run build:publish
```

推送到 `main` 后，GitHub Actions 校验成功才会将完整网站包发布到 [GitHub Releases](https://github.com/Miaozeqiu/ZError-uai/releases)。[下载最新版 experience.json](https://github.com/Miaozeqiu/ZError-uai/releases/latest/download/experience.json)。学习器使用同一版本的 [uai-learning.experience.json](https://github.com/Miaozeqiu/ZError-uai/releases/latest/download/uai-learning.experience.json)。附件的 `revision` 是源提交 SHA。`release.json` 记录版本、源提交、文件大小和 SHA-256，供匿名 API 限流时校验下载。PR 只校验，失败时保留上一版。本地运行 `npm run build:publish` 在 `dist/release/` 预览附件，无需手动提交编译产物。

ZError 支持从仓库链接导入；本地调试时，在该网站设置中使用上面的经验 HTTP 地址。加入 Open 官方目录需要另外登记此仓库，不由本仓库自行更改线上配置。

支持 HTTP 来源的 ZError CLI 可以安装两个本地经验包。

```sh
zerror websites install --json '{"host":"uai.unipus.cn","url":"http://127.0.0.1:8819/experience.json"}'
zerror websites install --json '{"host":"ucontent.unipus.cn","url":"http://127.0.0.1:8821/experience.json"}'
```

在学习器打开教程后，直接在 Agent 对话中要求完成当前教程。经验包会核对网站标记，自动播放、处理练习并进入下一课时。暂停后可以让 Agent 接着运行。

也可以通过 CLI 启动同一工作流。

```sh
zerror tools run --json '{"sessionId":"<对话ID>","name":"browser_site_uai_learning__lesson_study","args":{}}'
```

听力材料和题干由支持媒体转写的 ZError 按页面顺序在本机识别。首次使用会下载 SenseVoice 模型，随后将当前题组的文字材料交给答题模型。运行课程无需安装 Python、FFmpeg 或转写程序。

遇到需要看图的题组，Agent 先核对实际题图，再用 `lesson_suggest` 补充 `image_context`。提交回执不明确时先核对网站进度，再继续工作流。

## 目录

- `skills/uai/`：网站身份、经验、导航图谱、图标和编译产物。
- `skills/uai-learning/`：学习器的独立经验包。
- `src/runtime/`：页面识别和登录工具源码。
- `src/learning/`：课时与媒体工具源码。
- `scripts/`：构建、开发服务、仓库校验和沙箱回归。

经验只保存经过验证的通用步骤及稳定站内网址，不保存凭据、会话令牌、个人学习数据或具体答案。代码与经验采用 MIT；官网图标仅作网站标识，品牌权利归原权利人。
