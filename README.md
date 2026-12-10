# Luograph-Image（Telegraph-Image 修改版）

> **原版项目：[cf-pages/Telegraph-Image](https://github.com/cf-pages/Telegraph-Image)**
>
> 本项目是 Telegraph-Image 的二次开发版，基于原版提交 [`ef69018`](https://github.com/cf-pages/Telegraph-Image/commit/ef69018)（2026-07-25）继续开发，自 2026-12-04 起与原版独立维护。原版采用 CC0 1.0 协议，本项目沿用同一协议。
>
> 下文中 **「原版」** 均指上述上游项目；**「本版 / 本仓库」** 指当前这个修改版。除本文明确列出的改动外，其余功能、部署方式与限制均与原版一致。

一个基于 Cloudflare Pages 的免费图床：图片通过 Telegram Bot API 上传并存储在 Telegram 频道，也可以切换到 Cloudflare R2。无需服务器、无需域名，使用 `*.pages.dev` 即可部署。

---

## 目录

- [本版改了什么（速览）](#本版改了什么速览)
- [详细改动说明](#详细改动说明)
  - [1. 首页全面重做](#1-首页全面重做)
  - [2. 待传区、批量上传与 Telegram 相册合并](#2-待传区批量上传与-telegram-相册合并)
  - [3. 分类管理与可读链接](#3-分类管理与可读链接)
  - [4. 图片备注与 Telegram 消息格式](#4-图片备注与-telegram-消息格式)
  - [5. 删除记录时一并删除源文件](#5-删除记录时一并删除源文件)
  - [6. 图片边缘缓存](#6-图片边缘缓存)
  - [7. 后台三套视图与统一主题](#7-后台三套视图与统一主题)
  - [8. 测试补充](#8-测试补充)
- [原版已有、本版保留的功能](#原版已有本版保留的功能)
- [部署](#部署)
- [配置项](#配置项)
- [API 变化](#api-变化)
- [本地开发与测试](#本地开发与测试)
- [本版更新记录](#本版更新记录)
- [致谢](#致谢)

---

## 本版改了什么（速览）

| 功能 | 原版 | 本版 |
| --- | --- | --- |
| 首页样式 | 白色卡片 + 壁纸背景，页面可滚动 | 单屏玻璃拟态界面，整页不滚动，仅文件列表内部滚动 |
| 首页背景 | 首页内联 Bing 壁纸轮播（5 张，30 秒一张），`SITE_BACKGROUND` 优先 | 抽成 `site-background.js` 供首页与后台共用，所有页面按时钟相位同步轮播 |
| 上传前预览 | 选中文件后立即开始上传（最多 3 个并发） | 先进入**待传区**，可预览、移除、清空，确认后统一上传；失败可重试 |
| 批量上传 | UI 可多选，但 API 一次只收一个文件，每个文件一条 Telegram 消息 | 一次请求可提交多个 `file` 字段，响应逐文件返回，同批合并为相册 |
| Telegram 消息 | 每个文件一条消息 | 同批图片/视频合并为一条相册消息（每批最多 10 个），音频/文件按类型分组 |
| 分类 | 无 | 后台可新建、重命名、删除分类；上传时可选择分类 |
| 图片链接 | `/file/<id>`、短链接 | 新增可读链接 `/<分类>/<文件名>`，`/file/<分类>/<文件名>` 可作别名 |
| 备注 | 无 | 上传时可填备注（≤200 字），写入 Telegram caption |
| Telegram caption | 不附带 caption | 时间（UTC）+ 分类标签 + 备注 + 文件名 |
| 删除记录 | 只删 KV 记录，源文件保留 | 同时删除 R2 对象 / Telegram 消息；删不掉时如实提示 |
| 批量删除 | 无 | 新增 `POST /api/manage/delete/batch`，一次最多 500 条 |
| 图片缓存 | 无 `Cache-Control` | `FILE_CACHE_TTL` 为图片响应下发缓存头，配合 Cloudflare Cache Rules |
| 后台 | 单页内切换网格/瀑布流 | 拆成三个独立页面：表格管理、网格视图、瀑布流，共用玻璃主题 |
| 测试 | 基础单元测试与端到端测试 | 新增分类、相册合并、删除源文件、缓存、链接代理等测试 |

> 表格中「原版」列的判断基准是上文所述的上游提交，不包含上游在此之后可能新增的功能。

---

## 详细改动说明

### 1. 首页全面重做

**原版**：白色卡片式布局，卡片浮在壁纸背景上，页面可纵向滚动；壁纸轮播、`SITE_BACKGROUND` 覆盖和站点配置读取都写在 `index.html` 内联脚本里；选择文件后立即开始上传，最多 3 个并发。

**本版**：

- 重写为单文件、零构建依赖页面，改为玻璃拟态（半透明卡片 + 背景模糊 + 低饱和配色）样式。
- 整页按单屏设计：头部、上传区、结果区在一屏内排布，页面本身不滚动，只有文件列表内部滚动；移动端自适应。
- 背景逻辑抽成共享的 `site-background.js`，首页与后台共同使用：
  - 设置了 `SITE_BACKGROUND` 时使用该图片，优先级最高；
  - 未设置时调用 `/api/bing/wallpaper`，取 Bing 每日壁纸中的 5 张，每 30 秒切换一张；
  - 轮播按 wall clock 对齐，多个标签页、上传页与后台看到的壁纸保持同步；
  - `/api/config` 请求由共享脚本发起，页面其它脚本复用，避免重复请求。
- 保留原版的拖拽上传、粘贴上传、逐文件进度、URL / Markdown / BBCode / HTML 四种格式一键复制、部署自检提示与「旧版界面」入口（`/index-nuxt.html`）。
- 新增待传区、分类选择、备注输入和失败重试（见下一节）。

实现位置：`index.html`、`site-background.css`、`site-background.js`、`functions/api/bing/wallpaper/index.js`。

### 2. 待传区、批量上传与 Telegram 相册合并

**原版**：选择文件后立即上传，每个文件单独发一条 Telegram 消息；`POST /upload` 一次只处理一个文件。

**本版**：

- 新增**待传区**：选中的文件先以缩略图排队，显示数量、总大小和「将合并为 N 条消息」；可以单独移除、清空，确认后再统一上传。
- `POST /upload` 支持一次提交多个同名 `file` 字段，返回数组与提交顺序一致，每项为 `{ src }` 或 `{ error }`。
- 使用 Telegram 存储时自动合并成相册：
  - 图片和视频按选择顺序合成一条相册消息，每条最多 10 个；单张超过 10MB 的图片改为以文件形式单独发送。
  - MP3 / M4A 音频与其它文件按类型各自成组，每条最多 9 个；其它音频格式按文件发送。
  - 不同媒体类型分成不同相册，无法入组的文件单独发送。
  - 相册中每个文件的 caption 会标序号，如 `📄 [1/3] a.png`。
  - 相册请求遇到 429 / 5xx 时先整组重试，仍失败则自动回退为逐个串行发送；单个文件失败不会连累整批。
- 相册合并逻辑位于 `functions/utils/telegram-album.js`，由 `test/batch-upload.test.js` 以 mock 覆盖。

### 3. 分类管理与可读链接

**原版**：没有分类概念，上传只返回 `/file/<id>` 或短链接。

**本版**：

- 分类数据保存在 `img_url` KV 的 `category:list` 中，最多 100 个分类，名称最长 40 字。
- 后台「管理分类」支持新建、重命名、删除，以及在文件列表中为单个文件设置分类；公开上传页只显示只读下拉框。
- 新增 `GET /api/categories` 供前端读取分类列表。
- 带分类上传时返回可读路径，例如 `/bilibili/xxx.jpg`；`/file/bilibili/xxx.jpg` 也可访问。映射以内部 `path:` 键保存在 KV 中。
- 文件名冲突时自动追加数字后缀（`xxx-2.jpg`），不会覆盖已有文件。
- 删除分类只从分类列表移除，已生成的可读链接继续有效，文件在后台显示为未分类。
- 未绑定 `img_url` KV 时分类功能不可用，上传接口会返回 `400`。

实现位置：`functions/utils/categories.js`、`functions/utils/prettylink.js`、`functions/api/categories.js`、`functions/api/manage/categories.js`、`functions/api/manage/category/[id].js`、`functions/[category]/[name].js`、`functions/file/[category]/[name].js`。

### 4. 图片备注与 Telegram 消息格式

**原版**：上传到 Telegram 时不附带 caption。

**本版**：

- `POST /upload` 新增可选 `remark` 字段，最多 200 字，随文件保存。
- 使用 Telegram 存储时，caption 统一为：**时间（UTC）+ 分类标签（如 `#bilibili`，未分类为 `#未分类`）+ 备注 + 原始文件名**。
- 在后台修改某个文件的分类时，会尽力同步修改对应 Telegram 消息的 caption；重命名或删除分类不会重写历史消息。
- R2 文件以及本功能上线前上传的文件没有可编辑的 Telegram 消息，只更新后台记录。

实现位置：`functions/utils/telegram-caption.js`、`functions/utils/remark.js`、`functions/utils/telegram.js`。

### 5. 删除记录时一并删除源文件

**原版**：后台「删除」只移除 KV 记录，Telegram / Telegraph 上的源文件仍然保留。

**本版**：

- 删除时同时清理源文件：
  - R2 文件：直接删除存储桶中的对象；
  - Telegram Bot API 上传的文件：调用 `deleteMessage` 删除对应消息。
- 有两类情况只能删除记录：
  - 旧版 Telegraph 上传的文件没有删除接口；
  - Telegram 机器人只能删除 48 小时内发送的消息，更早的上传无法删除。
- 删除前会校验 id 确实存在于 KV 记录中，避免伪造 id 误删存储桶中的其它对象。
- 接口统一返回 `sourceDeleted` / `sourceState` / `sourceNote`，后台据此提示「记录与源文件已删除」或「记录已删除，但源文件未能删除」。
- 新增批量删除接口 `POST /api/manage/delete/batch`，一次最多 500 条，返回每个文件的处理结果；网格视图的批量删除使用该接口，不再逐个请求。

实现位置：`functions/utils/delete-file.js`、`functions/api/manage/delete/[id].js`、`functions/api/manage/delete/batch.js`、`functions/storage/*`。

### 6. 图片边缘缓存

**原版**：图片响应不下发缓存头。

**本版**：

- 新增环境变量 `FILE_CACHE_TTL`（单位：秒）。设置后，`/file/...` 和分类可读链接的响应会带上 `Cache-Control: public, max-age=N`。
- 配合 Cloudflare Cache Rules 即可让图片在边缘缓存，重复访问不再回源到 Telegram / R2。
- 缓存规则需要同时覆盖 `/file/...` 和 `/<分类>/<文件名>` 两种 URL，具体匹配表达式与注意事项见下文[图片边缘缓存配置](#图片边缘缓存配置)。

实现位置：`functions/file/[id].js`、`functions/file/[category]/[name].js`，测试见 `test/file-cache.test.js`。

### 7. 后台三套视图与统一主题

**原版**：一个后台页面内切换网格 / 瀑布流视图，样式较旧。

**本版**：

- 拆分为三个独立页面，均可从顶部导航互相切换：
  - `/admin.html`：**表格管理**（默认后台）。文件名前缀搜索、分类筛选、分页、分类管理、黑白名单、删除（含源文件）、预览等。
  - `/admin-imgtc.html`：**网格视图**。适合按缩略图浏览，支持批量复制链接、批量删除、批量下载、批量黑白名单、文件重命名、失效文件检测。
  - `/admin-waterfall.html`：**瀑布流视图**。按列展示图片，适合快速浏览。
- 三个页面统一使用玻璃拟态主题（`site-glass.css`、`admin-imgtc-theme.css`），并与首页共享背景（Bing 壁纸或 `SITE_BACKGROUND`）。
- 顶部导航均提供「图片管理 / 网格视图 / 瀑布流 / 上传页」入口。

实现位置：`admin.html`、`admin-imgtc.html`、`admin-waterfall.html`、`admin-imgtc.css`、`admin-imgtc-theme.css`、`site-glass.css`。

### 8. 测试补充

在原有测试基础上新增：

- `test/batch-upload.test.js`：多文件上传、相册分组、失败回退；
- `test/categories.test.js`：分类 CRUD 与校验；
- `test/prettylink.test.js`：可读链接生成、冲突后缀、解析与删除；
- `test/delete-source.test.js`：R2 / Telegram / Telegraph 三类来源的删除与失败回退；
- `test/file-cache.test.js`：`FILE_CACHE_TTL` 缓存头；
- `test/file-proxy.test.js`：文件代理行为。

---

## 原版已有、本版保留的功能

以下能力来自原版，本版未改变其行为（部分界面有调整）：

- Telegram Channel 存储，以及可切换的 Cloudflare R2 存储后端；
- 可插拔图片审查：Cloudflare Workers AI（推荐）与旧版 moderatecontent.com；
- 可选短链接（`ENABLE_SHORT_URLS`、`SHORT_URL_LENGTH`）；
- 后台上传保护与公开上传保护（`BASIC_USER` / `BASIC_PASS`、`UPLOAD_BASIC_USER` / `UPLOAD_BASIC_PASS`）；
- 防盗链（`ALLOWED_REFERERS`）；
- 白名单模式（`WhiteList_Mode`）；
- 站点自定义（`SITE_NAME`、`SITE_TITLE`、`SITE_BACKGROUND`、`HIDE_ADMIN_ENTRY`）；
- 部署自检（`GET /api/config` 返回 `ready` / `setup`）；
- 后台分页加载、文件名搜索、黑白名单、图片预览；
- 旧版 Nuxt 首页（`/index-nuxt.html`）与端到端测试框架。

> 这些功能的完整说明、截图与原版更新日志，请参阅[原版中文文档](https://github.com/cf-pages/Telegraph-Image/blob/main/README-zh.md)。本版只对上述改动负责。

---

## 部署

部署流程与原版相同，简要步骤如下：

1. Fork 本仓库。
2. 在 Cloudflare Dashboard 进入 Pages，选择「连接到 Git 提供程序」，选中你 fork 的仓库。
   - **构建命令**：`npm install`（Functions 依赖 `@cloudflare/pages-plugin-sentry`、`@sentry/tracing`，不安装会报 `Could not resolve "@cloudflare/pages-plugin-sentry"`）；
   - **构建输出目录**：`/`。
3. 部署完成后，在项目的「设置 → 环境变量」中添加 `TG_Bot_Token` 和 `TG_Chat_ID`，保存后**重新部署一次**。
4. 如需后台管理、分类、短链接、图片审查，再按需绑定 `img_url` KV、`img_r2` R2 存储桶、`AI` Workers AI。

Telegram Bot Token 与 Chat ID 的获取方法与原版完全一致，见[原版文档](https://github.com/cf-pages/Telegraph-Image/blob/main/README-zh.md#如何获取telegram的bot_token和chat_id)。

> 注意：修改环境变量或绑定后，都需要重新部署才会生效。

---

## 配置项

### 必填（与原版相同）

| 环境变量 | 示例值 | 说明 |
| --- | --- | --- |
| `TG_Bot_Token` | `123468:AAxxxGKrn5` | 从 [@BotFather](https://t.me/BotFather) 获取的 Telegram Bot Token |
| `TG_Chat_ID` | `-1234567` | 频道 ID，确保 Bot 是该频道或群组的管理员 |

### 本版新增

| 环境变量 | 示例值 | 说明 |
| --- | --- | --- |
| `FILE_CACHE_TTL` | `86400` | 为图片响应下发 `Cache-Control: public, max-age=N`（秒）。不设置则不下发缓存头 |

### 绑定（与原版相同）

| 类型 | 变量名称 | 说明 |
| --- | --- | --- |
| KV 命名空间 | `img_url` | 后台管理、分类、短链接、审查结果缓存都依赖它 |
| R2 存储桶 | `img_r2` | 配合 `STORAGE_PROVIDER=r2` 使用 |
| Workers AI | `AI` | 启用内置图片审查 |

### 其余变量

`BASIC_USER`、`BASIC_PASS`、`UPLOAD_BASIC_USER`、`UPLOAD_BASIC_PASS`、`ENABLE_SHORT_URLS`、`SHORT_URL_LENGTH`、`MODERATION_PROVIDER`、`MODERATION_AI_MODEL`、`CF_ACCOUNT_ID`、`CF_API_TOKEN`、`ModerateContentApiKey`、`ALLOWED_REFERERS`、`STORAGE_PROVIDER`、`SITE_NAME`、`SITE_TITLE`、`SITE_BACKGROUND`、`HIDE_ADMIN_ENTRY`、`WhiteList_Mode`、`disable_telemetry` 的含义与取值均与原版相同，详见[原版中文文档的配置项一览](https://github.com/cf-pages/Telegraph-Image/blob/main/README-zh.md#配置项一览)。

#### 图片边缘缓存配置

1. 站点需绑定**自定义域名**（`*.pages.dev` 无法配置缓存规则），并在 Cloudflare 中开启代理（橙色云朵）。
2. 添加环境变量 `FILE_CACHE_TTL`（如 `86400`）并重新部署。
3. 在 Cloudflare「缓存 → Cache Rules」中新建规则，匹配表达式建议：

   ```
   (starts_with(http.request.uri.path, "/file/"))
   or (http.request.uri.path.extension in {"png" "jpg" "jpeg" "gif" "webp" "avif" "bmp" "svg" "ico" "mp4" "webm" "mov" "m4v" "mp3" "ogg" "wav" "m4a" "pdf"})
   ```

4. 缓存资格选「符合缓存条件」，边缘 TTL 与浏览器 TTL 均选「遵循源站」。

注意：

- 命中缓存时请求不会进入 Pages Functions，防盗链、白名单、黑名单和图片审查只对回源请求生效。
- 删除或拉黑图片不会自动清除已缓存的边缘副本，需要在 Cloudflare 控制台按 URL 或前缀清除缓存。
- 不建议把整个域名设为缓存范围，以免缓存 HTML 页面或 JSON 接口。

---

## API 变化

### `POST /upload`

在原版基础上新增：

- 一次提交多个文件：重复使用 `file` 字段，响应按提交顺序返回数组。
- `categoryId`：可选，来自 `GET /api/categories`；id 不存在时整批返回 `400`，不会上传。
- `remark`：可选，最多 200 字，写入文件记录和 Telegram caption。

```bash
curl -F "file=@a.png" -F "file=@b.png" \
     -F "categoryId=cat-1234abcd" \
     -F "remark=周末露营" \
     https://your.domain/upload
```

```json
[
  { "src": "/bilibili/a.png" },
  { "src": "/bilibili/b.png" }
]
```

### 新增接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/categories` | 公开读取分类列表 |
| `POST` | `/api/manage/categories` | 后台分类增删改（`create` / `rename` / `delete`） |
| `POST` | `/api/manage/delete/batch` | 批量删除记录与源文件，一次最多 500 条 |

### 行为变化

- `DELETE /api/manage/delete/<id>`：现在会同时删除源文件，并返回 `sourceDeleted` / `sourceState` / `sourceNote`。
- 图片可读链接 `/<分类>/<文件名>` 为新增形式，原 `/file/<id>` 与短链接继续有效。

---

## 本地开发与测试

```bash
npm install
npm start      # wrangler pages dev，端口 8080，后台账号密码默认 admin/123
npm test       # 单元测试（mocha）
```

端到端测试为可选项，需自行安装 Playwright：

```bash
npm install --no-save playwright && npx playwright install chromium
npm run start:r2   # 终端 1：使用本地模拟 R2，无需 Telegram 凭据
npm run test:e2e   # 终端 2
```

端到端测试覆盖待传区、批量上传、拖拽上传、文件取回、四种输出格式、配置自检和后台页面，截图输出在 `test/e2e/output/`。可用 `E2E_BASE_URL` 指定站点地址，用 `E2E_CHROMIUM` 指定 Chromium 可执行文件路径。

> 后台页面从 `cdn.jsdelivr.net` 加载 Vue 与 Element UI，无法访问该 CDN 时后台会显示空白。

---

## 本版更新记录

### 2026-12-06 — 缓存与视觉

- 新增 `FILE_CACHE_TTL`，为图片响应下发 `Cache-Control`，配合 Cloudflare Cache Rules 实现边缘缓存；新增 `test/file-cache.test.js`。
- 首页与后台统一玻璃拟态主题，新增 `site-glass.css`。
- 首页背景抽成共享的 `site-background.js`：首页与后台共用同一背景，Bing 壁纸轮播按时钟相位跨页面同步，`SITE_BACKGROUND` 仍然优先。
- 后台三个页面补全导航与响应式布局。

### 2026-12-05 — 删除源文件与相册上传

- 后台删除记录时一并删除 R2 对象或 Telegram 消息，返回 `sourceDeleted` / `sourceState` / `sourceNote`；旧版 Telegraph 文件与超过 48 小时的 Telegram 消息只删记录。
- 新增批量删除接口 `POST /api/manage/delete/batch`，网格视图的批量删除改用该接口。
- 首页新增待传区；Telegram 存储支持相册合并、分组与失败串行回退。
- `POST /upload` 支持多文件、`categoryId`、`remark`。
- 新增 `test/delete-source.test.js`、`test/batch-upload.test.js`。

### 2026-12-04 — 分类、可读链接与界面重做

- 新增分类管理：后台 CRUD、公开分类接口、上传时选择分类。
- 新增可读链接 `/<分类>/<文件名>` 与 `/file/<分类>/<文件名>` 别名，冲突自动加数字后缀；新增 `test/categories.test.js`、`test/prettylink.test.js`。
- Telegram caption 增加 UTC 时间、分类标签、备注和原始文件名；后台改分类时尽力同步 caption。
- 首页与后台页面整体重做，后台拆分为表格管理、网格视图、瀑布流三个页面，新增 `admin-imgtc-theme.css`。
- 停止上游自动同步，本仓库转为独立维护。

---

## 致谢

- 原版项目：[cf-pages/Telegraph-Image](https://github.com/cf-pages/Telegraph-Image)，作者及所有贡献者。
- Hostloc @feixiang 和 @乌拉擦 提供的思路和代码。
- BrowserStack 与 Cloudflare 对原版项目的支持。

本项目在原版基础上修改，同样采用 [CC0 1.0](LICENSE) 协议。
