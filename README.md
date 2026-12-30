# Manuscript Radar · 科研投稿雷达

## 本地适配版 1.2.27.2

基于 [上游 1.2.27](https://github.com/shice951229-oss/manuscript-radar/tree/7ca9199dde762392f0139edc5730b400beba9db7)。本目录是可继续开发的工作副本。

| 环境 | 构建命令 | 解析路径 |
| --- | --- | --- |
| ego lite / Chromium | `node tools/build.mjs ego-lite ../dist/ego-lite` | MV3 Service Worker 和 [Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen) |
| macOS Safari / WebKit | `node tools/build.mjs safari ../dist/safari` | 非持久后台文档和 DOMParser |

构建无第三方依赖，建议使用 Node.js 22.12 或更高版本。每个目标使用独立目录。ego lite 在 `chrome://extensions/` 中加载构建目录。Safari 选择 Safari 构建目录或其 ZIP，[Apple 文档](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)说明了临时加载与正式分发的区别。WKWebView 宿主还需要接入 [WKWebExtensionController](https://developer.apple.com/documentation/webkit/wkwebextensioncontroller)。

### 本地变更

- Editorial Manager 等待动态登录框，在原登录页处理 ORCID 返回。期刊改用已有账号选择页时，仅接受页面上唯一且与绑定值一致的 ORCID。不会选择重新绑定账号。新授权、验证码和身份不符都会停止自动操作。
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

第一条使用模拟浏览器接口，检查权限、初始化、消息通信、离屏页面并发、稿件识别、备份保护、EM 登录返回、账号一致性和临时标签清理。第二条要求 macOS 15.4 或更新版本、支持 WKWebExtension 的 SDK 和命令行开发工具。测试程序在非持久上下文中启动后台、控制台和弹窗，只用虚构数据。可把构建后的 Safari 文件夹或 ZIP 的绝对路径作为脚本参数。两种测试均不请求真实投稿网站。

---

以下为原版功能背景，适配版的安装步骤和默认值以上文为准。

一款面向**科研人员与课题组**的通用 Manifest V3 浏览器扩展（支持 Chrome / Edge / Brave / ego-lite 等 Chromium 内核浏览器）。

**纯本机运行、无任何第三方服务器、零遥测、多账号 AES-256-GCM 加密存储。**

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
   - **导出与加密备份**：支持一键导出 Markdown / CSV 汇总表，以及使用用户密码（PBKDF2-SHA256 + AES-GCM）加密的 JSON 备份与恢复。

> 完整版本变更请查看 [CHANGELOG.md](CHANGELOG.md)。

---

## 安装步骤（Chrome / Edge / ego-lite）

1. 克隆或下载本仓库到本地：
   ```bash
   git clone https://github.com/shice951229-oss/manuscript-radar.git
   ```
2. 打开浏览器地址栏，输入 **`chrome://extensions`**（Edge 为 **`edge://extensions`**）。
3. 开启右上角 **「开发者模式」**。
4. 点击 **「加载已解压的扩展程序」**，选择仓库根目录即可完成安装。

---

## 隐私与安全设计

- **源码零硬编码凭据**：仓库内 `data/presets.js` 仅包含虚构示例记录，不含任何真实账号、密码或稿件信息。
- **本机加密库**：账号密码通过浏览器本地不可导出的 IndexedDB `CryptoKey`（AES-256-GCM）加密后存储在 `chrome.storage.local`。
- **域名白名单**：自动填表仅在 `lib/constants.js` 白名单内的官方 HTTPS 登录域名上触发。
- **只读查询**：仅读取投稿状态页面，绝不会提交、修改或撤回任何稿件。

## 开源许可

[MIT License](LICENSE)
