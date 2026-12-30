# 更新日志（Changelog）

本文件记录 **Manuscript Radar · 科研投稿雷达** 的所有重要版本变更。

---

## [1.2.29.1] · 源码更新，尚未发布

- Springer Nature 优先使用当前稿件会话，识别 ORCID 的账号选择页。区分网站不可用、账号不匹配和本人验证，保留上次核实的稿件状态及审稿进度。
- 移除 Cookie 管理权限。Snapp 定时巡检不会主动登录，遇到新的 ORCID 授权请求时停止。
- Editorial Manager 独立账号通过期刊自己的登录入口打开内嵌表单，只选择作者角色。同一轮不会对同一期刊的同一账号重复提交登录。
- 查询改用普通后台标签，避免部分浏览器保留已卸载的固定标签。增加登录、状态解析、标签清理和版本比较测试。

## [1.2.29] - 2026-12-30 · 弹窗布局与 Wiley Authors 登录

- 将工具栏弹窗恢复至默认 390 像素宽，兼容较窄窗口。刊名和状态标签不再互相挤压，日期完整靠右，过长文字可悬停查看，稿件卡片支持键盘操作。
- Wiley 查询区分页面加载、邮箱登录、密码输入、验证码和创建密码。遇到需要本人操作的页面立即停止，未确认稿件时保留原记录。
- 定时巡检只复用 Wiley 已登录会话。手动查询同一账号的多篇稿件时，避免重复发起登录。未增加网站权限。
- 新增窄窗口、长刊名、登录跳转、账号匹配及验证页面的回归测试。

## [1.2.28] - 2026-12-30 · Windows 和 macOS 同步发布

- Windows 和 macOS 的 Chromium 版共用同一份代码，Safari / WebKit 版保留独立的后台解析方式。新增一次构建三个 ZIP 并校验 Chromium 包的打包脚本。
- 弹窗和控制台显示 GitHub 正式版更新提示，按平台提供下载入口，可暂缓 7 天。「设置与备份」支持手动检查与关闭自动检查。
- 自动检查最多每 24 小时一次。断网、限流或数据格式异常时保留上次核实的结果。检查不发送稿件或账号信息，不增加网站权限，不触发投稿巡检。
- 旧版用户先备份，手动升级一次。Chromium 用户覆盖原目录后重新加载，勿先卸载。

## [1.2.27.2] - 2026-12-30 · 本地适配版

- 等待 EM 动态嵌套登录页就绪，验证成功后仍使用原页面的期刊回调。识别重定向后的已有账号登录入口，核对绑定 ORCID，避免误选「继续授权」。
- 区分网站验证、等待授权、页面跳转和身份不匹配。保留旧状态，查询成功后清除该篇提示。新增失败筛选、单篇及勾选重试、核对时间和防重复查询。
- 限制 EM 导航范围，要求期刊、账号及稿件能唯一对应。清理查询产生的后台标签。未新增浏览器权限。

## [1.2.27] - 2026-12-22

### 修复
- **ScholarOne 管理员退回/草稿状态解析完善**：
  - `parseGenericTable()` 新增识别 `Returned by Administrator / Editorial Office / Editor`、`Returned to Author`、`Sent Back to Author` 与 `Unsubmitted`，并保留组合状态（如 `Returned by Administrator (Draft)`）。
  - 从 `Draft (<ID>)` 单元格中精准提取纯净稿件号（正则匹配标准连字符编号格式），避免混入前缀文字。
  - 优先采用状态文本中的显式日期（如 `Returned by ... on DD-Mon-YYYY`），不再被表格中的 `CREATED` 创建日期覆盖。
- **退回与草稿阶段归类修正**：
  - `classifyStage()` 将 `returned by administrator`、`returned by editor`、`returned by editorial office`、`returned to author`、`unsubmitted`、`draft` 以及中文 `退回` / `需修改重投` / `未提交` 归入高优先级红色 **「需处理」（`action`）**，不再误落入默认的「编辑处理」；升级重载后自动纠偏历史卡片阶段。

---

## [1.2.26] - 2026-12-22

### 关键修复
- **彻底修复 Springer Nature `ERR_TOO_MANY_REDIRECTS` 与跨 ORCID 切号残留 `Not Found`**：
  - 实测定位 `https://idp.springernature.com/logout` 会跳转到 HTTP 404，且 `idp_session`（带 `Secure`）与 `idp_session_http` / `idp_marker`（无 `Secure` 但通过 HTTPS 下发）一旦只清一半就会触发 `/auth/personal/springernature` ↔ `/authorize` 无限重定向循环。
  - 新增 `cookies` 权限与 `https://*.springer.com/*`、`https://*.biomedcentral.com/*` host 权限（共 27 组）；实现 `clearSnAuthCookies()`，按 6 个精确认证 Cookie 名（`idp_session`、`idp_session_http`、`idp_marker`、`csrf-token`、`idp_remember`、`session`）× 全部 SN 官方子域与 `https://`/`http://` 双协议成对清理（含 `partitionKey`），不再访问返回 404 的 `/logout`。
  - 遇到错误页时自动清理 SN 认证 Cookie 并自愈重试一次；若仍失败，红条直接展示具体域名路径与中文提示，巡检日志完整记录 `removed`、`remaining` 及异常（不再静默吞错）。
- **修复新版 Editorial Manager（`useNewLoginUI`）账密登录**：
  - `fillStandardLoginForm()` 改为在 `world: 'MAIN'` 执行（确保内联 `doLogin('author')` 角色提交正常生效），递归穿透 3 层同源 `iframe`，补充匹配 `input#passwordTextbox` / `input#username` 并扩大折叠切换按钮识别（如 `traditional login` / `editorial manager username`），成功打通 *JEK* 等期刊自动登录。
- **ORCID 切号稳定性提升**：`signOutOrcidAndWaitSigninForm()` 优先走官方 `/signout`，若仍被弹回 `/my-orcid` 再补清 `orcid.org` Cookie 后重试。

---

## [1.2.19] - 2026-12-22

### 修复
- **Frontiers Review Forum 状态误判修复**：修复 `parseFrontiers()` 在异步状态句未渲染完时误命中顶部静态 7 步进度条（如把 `Editorial Assignment` 误标为 `Review Finalized`）的问题。现仅匹配完整状态句或进度条中明确处于激活态的单个节点，未加载完成时返回 `emptyShell: true`。
- **Frontiers SPA 静默轮询优化**：Frontiers 跳过无 JS 的 HTTP 预检，改走后台静默固定标签页并使用 `waitForTableItems()` 轮询等待最多 12 秒，确保真实状态渲染后再提取。

---

## [1.2.18] - 2026-12-22

### 新增功能
- **新变动稿件自动置顶**：巡检检测到状态变化后，对应稿件自动置顶并高亮绿色边框、显示「新变动 · 已置顶」角标与「旧状态 → 新状态」变更提示条；控制台与弹窗列表同步置顶排序。
- **已读管理**：不再在打开控制台时自动清空未读标记，改为提供单篇 **「已阅并取消置顶」** 与工具栏 **「全部标为已读 (N)」** 按钮。
- **ScholarOne Manuscripts 全流程支持**：支持 `*.manuscriptcentral.com` 登录表单（`USERID` / `PASSWORD` / `#logInButton`）、登录后在页面主世界（`world: 'MAIN'`）自动点击 `Author` 与 `Submitted Manuscripts` / `Manuscripts with Decisions`，并优先解析 `Awaiting Admin Processing`、`Awaiting AE Assignment` 等具体状态。
- **主流投稿域名白名单全量覆盖**：将内置 104 本主流期刊涉及的全部 25 组官方 HTTPS 域名纳入 `manifest.json` 权限与白名单（补齐 ScholarOne、MDPI、PeerJ、AHA、Neurology、Research Exchange、Science、PNAS、NEJM、JAMA、ACP、JCI、Cureus、DovePress 等，覆盖率 104/104）。
- **已存数据自动迁移**：升级重载后自动修复本地已保存记录中的撞车 EM 期刊地址，并按最新规则重算历史错误阶段分类。

### 关键修复
- **Editorial Manager（EM）解析与登录全面修复**：
  - 修复 EM + ORCID 账号误走本地账密框的问题，新增标准 Aries EM 弹窗（`OrcidPopUp.aspx?authenticate=1`）与 Identity SSO 两种 ORCID 静默授权登录流程，且在 `default2.aspx` 落到 `mainpage.html`（如 Wolters Kluwer / LWW 期刊）时自动直跳 `/{journal}/login.ashx`。
  - 修复刚提交、尚未分配 `Manuscript Number` 的 EM 新稿件被跳过的问题（改为仅在编号与标题均为空时跳过）。
  - 修复 `default2.aspx` 同源 `iframe` 外壳页读取与多行表头 / `colspan` 列对齐；当页面同时存在空表与 `Author Main Menu` 时回退扫描全部非空目录，并在直接跳转无结果时在 `MAIN` 世界点击目录链接。
  - 扩大 EM 目录抓取范围（补齐 `Submissions Waiting for Author's Approval`、`Submissions Sent Back to Author`、`Incomplete Submissions`、`New Submissions`），并跳过 `(0)` 空目录。
  - 实测核验全部 37 个 EM 期刊缩写，修正 9 个错误/撞车地址（*Behavioural Brain Research* → `bbres`、*Neurotherapeutics* → `neurot`、*Neurobiology of Disease* → `ynbdi`、*Journal of Affective Disorders* → `jafd`、*International Journal of Nursing Studies* → `ns`、*The Spine Journal* → `spinee`、*Archives of Physical Medicine and Rehabilitation* → `archives-pmr`、*Computers in Biology and Medicine* → `cibm`、*Artificial Intelligence in Medicine* → `aiim`）；更新 *Neuropsychobiology* 至 ScholarOne 入口。
- **多 ORCID 作者切换防串号**：
  - 切换 ORCID 作者前先登出 Springer Nature IDP（`idp.springernature.com/logout`），防止残留 Cookie 导致详情页返回 `Not Found`。
  - 登出 `orcid.org/signout` 后轮询等待并确认进入全新登录表单，填写前先清空残留邮箱防止拼接；登录后校验页面 ORCID iD 与目标账号一致；遇到 `Not Found` 自动清空会话并自愈重试一次。
  - 补齐 Springer Nature 登录页「Continue with ORCID」自动点击，以及英文与浏览器自动翻译中文页面（含 `YYYY年MM月DD日`）的双语解析。
- **状态分类误判修复**：
  - 修复 Springer Nature 外审详情中的 `"2 reviewer(s) that have accepted to review"` 被误分类为 **「已接收」** 的问题（改为只按主状态词分类并排除审稿人接受邀请表述，同时精简审稿进度摘要）。
- **稳定性、真静默与安全优化**：
  - **彻底恢复无打扰静默巡检**：针对部分 Chromium / ego-lite 浏览器忽略 `state: 'minimized'` 导致弹出可见窗口的问题，改为优先在现有窗口内使用单个 **`active: false, pinned: true` 后台静默固定标签页**（不切屏、不弹窗、不抢焦点，查完自动关闭）；同时强化 Pass 1 HTTP 预检，对已登录的 Editorial Manager 直接尝试 `AuthorMainMenu.aspx` 并跳过 `(0)` 空目录。
  - **顶部导航栏单行布局优化**：加宽容器（`1260px`）并精简上次巡检时间显示（悬停看完整时间），确保「静默巡检全部」按钮在桌面端稳定单行展示。
  - 修复离屏 `DOMParser` 解析含内联事件 HTML 时触发的 CSP 警告：解析前剥离 `<script>`、`<style>`、`<noscript>` 与标签内 `on*=` 属性。
  - 后台标签页中途被关闭时自动重建；延长各平台异步表格轮询等待时间避免提前关闭。
  - 去除误导性的「请检查账号密码」兜底文案，改由红条与巡检日志精确展示真实原因。

---

## [1.1.0] - 2026-12-21

### 新增与优化
- 通用化改造：移除个人定制指标卡片，完整展示 **中科院分区（1区–4区）** 与 **JCR 分区（Q1–Q4）** 交互式统计与筛选。
- 新增 **主流期刊库** 标签页（内置 104 本期刊、8 大类别，支持联想自动带入平台、网址与分区）。
- 升级两层静默查询机制（Service Worker 离屏解析优先，最小化后台窗口回退）。
- 开源公开版使用虚构示例预设数据，源码零凭据、零隐私泄露，并附暗色主题预览图。
