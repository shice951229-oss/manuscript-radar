# Manuscript Radar · 科研投稿雷达

一款面向**科研人员与课题组**的通用 Manifest V3 浏览器扩展（支持 Chrome / Edge / Brave / ego-lite 等 Chromium 内核浏览器）。

**纯本机运行、无任何第三方服务器、零遥测、多账号 AES-256-GCM 加密存储。**

![Manuscript Radar 界面预览](assets/dashboard-preview.jpg)

---

## 核心特性

1. **多账号并存与防串号切换（适合个人多邮箱与团队协作）**
   - 支持同时保存无限个 **ORCID、Editorial Manager 独立账号、ScholarOne、Wiley、Frontiers、Karger** 账号配置。
   - 巡检时按账号自动分组并**串行切换**；跨 ORCID 作者切换前自动清理目标平台与 ORCID 会话并核验目标 ORCID iD，避免串号或限流。
2. **新变动自动置顶 & 静默后台查询**
   - **新变动置顶**：检测到状态变化的稿件自动置顶并绿色高亮显示「旧状态 → 新状态」，支持单篇「已阅并取消置顶」与「全部标为已读」。
   - **优先层（零界面）**：直接在 Service Worker 中使用 `fetch()` + 离屏 `DOMParser` 静默解析状态，不新建任何标签页或窗口。
   - **回退层（最小化无焦点）**：仅在会话过期需重新登录、切换 ORCID 或遇到 SPA/ScholarOne 页面时，短暂创建最小化后台窗口完成登录与读取，完毕立即自动销毁。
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
