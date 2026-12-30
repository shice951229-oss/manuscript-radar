# Manuscript Radar · 科研投稿雷达

在浏览器本地管理稿件、账号和转投记录，按需查询投稿状态。初次安装默认只手动巡检。

## [下载正式版](https://github.com/shice951229-oss/manuscript-radar/releases/latest) · v1.2.29

**主分支源码为 v1.2.29.1，尚未发布安装包。** 本次源码更新改进了 Springer Nature 的 ORCID 登录和 Editorial Manager 的独立账号登录。需要测试这些修复时，请按下文「从源码构建」操作。插件的更新提示只跟踪正式发布。

v1.2.29 正式版恢复了工具栏弹窗的默认宽度 390 像素。刊名、稿件标题与状态分行显示，日期靠右。悬停可查看过长的文字，用 Tab 和回车也可以打开稿件。

**从 1.2.27.2 或更早版本升级的用户，请先手动更新一次。** 旧版没有检查更新的代码。升级前在「设置与备份」导出 JSON 并妥善保管。

| 使用环境 | 在发布页选择 | 安装方法 |
| --- | --- | --- |
| Windows · Edge、Chrome 或支持 Chromium 扩展的 ego lite | `Manuscript-Radar-Windows-v….zip` | 解压到固定目录，如 `C:\Extensions\Manuscript-Radar` |
| macOS · ego lite、Chrome、Edge 等 Chromium 浏览器 | `Manuscript-Radar-ego-lite-v….zip` | 解压到固定目录 |
| macOS · Safari 或接入 WKWebExtension 的宿主 | `Manuscript-Radar-Safari-v….zip` | 按 [Apple 的运行说明](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)加载临时扩展，长期分发需另行打包签名 |

**Chromium 首次安装**　打开 `edge://extensions/` 或 `chrome://extensions/`，启用开发者模式，选「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的文件夹。Windows 和 macOS 的 Chromium 包使用相同程序。请从发布页 Assets 下载对应平台包。

**Chromium 就地升级**　保存未完成的编辑，等当前巡检结束，将解压后的内容覆盖到原扩展文件夹，保持路径和浏览器配置不变。打开扩展管理页，在原卡片点「重新加载」，再打开控制台核对版本和数据。**不要先卸载，也不要换目录重新安装。** 可参考 [Edge 重新加载说明](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading)和 [Chrome 重新加载说明](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#reload)。

**跨电脑迁移**　在原设备导出 JSON，将文件安全传到另一台电脑，在「设置与备份」输入原备份密码并导入。导入会替换目标端的稿件、账号列表及巡检设置，请先备份目标端已有数据。JSON 只加密密码库，稿件和账号备注为明文。各设备独立保存数据，不自动同步。

### 更新提示

从 v1.2.28 起，首次打开弹窗或控制台后，默认每 24 小时最多自动检查一次 [GitHub 最新正式发布](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)。检查时只读取这个公开仓库的发布信息，省略登录凭据，不发送稿件、账号、密码或本机版本。不会下载执行远程代码或自动安装。

有新版本时，弹窗和控制台会显示更新说明与对应平台的下载入口。找不到匹配包时可查看发布页。支持桌面通知的浏览器还会尝试提醒一次。可以选择「7 天后提醒」，也可以在「设置与备份 → 版本更新」关闭自动检查或随时手动检查。断网或请求受限时保留上次核实的结果。版本检查与稿件巡检互不影响。

还未安装新版的用户可以在 GitHub 仓库的 Watch → Custom 中订阅 Releases，详见 [GitHub 通知设置](https://docs.github.com/en/subscriptions-and-notifications/get-started/configuring-notifications)。

### 从源码构建

| 环境 | 构建命令 | 解析路径 |
| --- | --- | --- |
| Windows · Edge / Chrome / ego lite | `node tools/build.mjs windows ../dist/windows` | MV3 Service Worker 和 [Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen) |
| macOS · ego lite / Chromium | `node tools/build.mjs ego-lite ../dist/ego-lite` | 同 Windows |
| macOS Safari / WebKit | `node tools/build.mjs safari ../dist/safari` | 非持久后台文档和 DOMParser |

构建不依赖第三方包，建议使用 Node.js 22.12 或更高版本。选择独立、空白的输出目录。WKWebView 宿主需接入 [WKWebExtensionController](https://developer.apple.com/documentation/webkit/wkwebextensioncontroller)。

发布时用 Python 3.9+ 执行 `python3 tools/package.py ../dist/release`（Windows 可用 `py -3 tools/package.py ../dist/release`）。脚本从同一个 manifest 生成三个 ZIP 和 `SHA256SUMS.txt`，并核对 Chromium 两包完全一致。使用与版本对应的 `vX.Y.Z` 正式标签，保留脚本生成的文件名，供插件识别下载入口。

### 登录和查询

- **Wiley Authors**　插件先等作者主页加载并查找目标稿件。若出现 Wiley CONNECT 登录页，手动查询支持邮箱与密码分步登录。遇到验证码、注册、创建或更新密码时会停止，不填写验证码、不设置密码。请在官网自行完成后回到雷达，点相应稿件的「重试查询」。如更换了密码，请在账号矩阵中自行更新保存的登录信息。
- Wiley 定时巡检仅使用浏览器现有会话，不自动提交邮箱或密码。同一轮手动查询中，同一账号最多尝试一次登录。未能唯一核实时保留上次成功保存的状态。
- **Springer Nature（Snapp）** 先打开目标稿件页，优先使用现有会话。手动查询可识别 ORCID 的账号选择页，只在唯一的身份标识与绑定账号一致时继续。定时查询不会发起新的 Snapp 登录。网站暂时不可用或无法确认稿件时，保留原状态和历史。扩展不再请求 Cookie 管理权限。
- **Editorial Manager 独立账号** 等待期刊内嵌登录框加载，只使用同一期刊的 Author Login。每轮对同一期刊的同一账号最多提交一次。查到准确的稿件号后停止读取其他目录。
- **Editorial Manager 绑定 ORCID 的稿件** 在原登录页处理 ORCID 返回。期刊改用已有账号选择页时，仅接受页面上唯一且与绑定值一致的 ORCID。不会选择重新绑定账号。新授权、验证码和身份不符都会停止自动操作。
- 「查询未完成」可快速筛选，单篇点「重试查询」，多篇点「选择重试」并逐项勾选。提交空列表不会触发全量巡检。只在读取到匹配稿件后清除相应的失败提示。
- 后台优先复用网站已有会话。EM 出现空稿件号时，要求规范化后的完整标题唯一匹配。查询日志不记录 EM 回调参数或同页其他稿件号。
- 首次安装仅手动巡检，保留已有状态。空白列表可选择加载离线示例。手动添加稿件时默认使用当前浏览器会话，账号可选。
- 空白控制台打开时自动进行本机解析自检，设置页可随时复测。两种后台共享解析函数，适配窄窗口、剪贴板和可选通知接口。
- 未授权的跨站表单不使用绑定密码。ORCID 凭据限于其官方源。稿件号冲突或标题匹配不唯一时停止更新。移除未使用的全站可选权限。
- JSON 备份中的密码库经过加密，稿件与账号备注仍为明文。请保管好备份。内置期刊分区和 IF 为仓库参考值，使用前需核对。
- 默认不启用自动巡检。ORCID 切换登录时可能影响同一浏览器中已存在的会话。动态页面解析会使用临时后台标签。

### 回归测试

```sh
node --test tests/*.test.mjs
sh tests/webkit/run.sh
```

第一条检查三个构建、版本比较、下载地址、提醒频率、断网与限流、权限、消息通信、离屏解析、备份、EM 登录返回、账号匹配和临时标签清理。第二条要求 macOS 15.4 或更新版本、支持 WKWebExtension 的 SDK 和命令行开发工具。测试程序在非持久上下文中启动后台、控制台和弹窗，只用虚构数据。可把 Safari 构建文件夹或 ZIP 的绝对路径作为脚本参数。两种测试均不请求真实投稿网站。

---

![Manuscript Radar 界面预览](assets/dashboard-preview.jpg)

---

## 核心特性

1. **多账号并存与防串号切换（适合个人多邮箱与团队协作）**
   - 支持同时保存无限个 **ORCID、Editorial Manager 独立账号、ScholarOne、Wiley、Frontiers、Karger** 账号配置。
   - 巡检按账号分组并串行进行。已知 ORCID 一致时复用会话，切换账户时通过 ORCID 官网正常退出和登录。
2. **新变动自动置顶 & 静默后台查询**
   - **新变动置顶**：检测到状态变化的稿件自动置顶并绿色高亮显示「旧状态 → 新状态」，支持单篇「已阅并取消置顶」与「全部标为已读」。
   - **优先层（零界面）**：直接在 Service Worker 中使用 `fetch()` + 离屏 `DOMParser` 静默解析状态，不新建任何标签页或窗口。
   - **后台标签页**用于会话过期或动态页面。扩展会清理查询使用的临时标签，并保留用户打开的标签。
3. **内置主流学术期刊导航库（104 本期刊 / 8 大类别，域名白名单全覆盖）**
   - 涵盖 **综合顶刊、临床医学与内科、神经/脑科学/卒中、精神/心理/行为、公卫/老年/护理/方法学、疼痛/康复/骨科/影像、免疫/生医/生命科学、工程/计算机/AI**。
   - 完整列出 **中科院分区（1区 / 2区 / 3区 / 4区）** 与 **JCR 分区（Q1 / Q2 / Q3 / Q4）** 及估算 IF；新增或记录转投时支持输入联想自动带出平台、网址与分区。
4. **多平台精确状态解析**
   - 支持 **Editorial Manager**（含 ORCID 弹窗/SSO 登录、多目录扫描及尚未分配稿件号的新投稿）、**Springer Nature Snapp**（中英文双语）、**ScholarOne Manuscripts**（自动进入 Author 队列）、**Wiley Authors** 与 **Frontiers**。
5. **全流程科研管理工具**
   - **转投轨迹追踪**：把同一篇论文历次拒稿、建议转投、搁置与当前期刊串联成完整时间线。
   - **停滞预警 & 一键催稿信**：超过自定义天数阈值自动标黄/标红预警，并可一键生成并复制定制英文进度问询邮件。
   - **导出与备份**　支持 Markdown / CSV 汇总表和 JSON 备份。备份密码用于加密 JSON 中的密码库（PBKDF2-SHA256 + AES-GCM）。

> 完整版本变更请查看 [CHANGELOG.md](CHANGELOG.md)。

---

## 隐私与安全设计

- **源码零硬编码凭据**：仓库内 `data/presets.js` 仅包含虚构示例记录，不含任何真实账号、密码或稿件信息。
- **本机加密库**：账号密码通过浏览器本地不可导出的 IndexedDB `CryptoKey`（AES-256-GCM）加密后存储在 `chrome.storage.local`。
- **域名白名单**：自动填表仅在 `lib/constants.js` 白名单内的官方 HTTPS 登录域名上触发。
- **只读查询**：仅读取投稿状态页面，绝不会提交、修改或撤回任何稿件。

## 开源许可

[MIT License](LICENSE)
