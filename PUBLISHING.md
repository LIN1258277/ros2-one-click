# 发布到 VS Code 扩展市场的完整步骤

当前状态：代码、图标、README（中英）、LICENSE、CHANGELOG 都已就绪，`vsce package` 校验通过。剩下的事情分成「只能你来做」和「发布命令」两部分。

---

## 一、只能由你完成的前置工作

### 1. 注册发布者（Publisher）

1. 用 Microsoft 账号登录 <https://dev.azure.com>，首次会要求创建一个组织（organization），随便起名
2. 打开 <https://marketplace.visualstudio.com/manage>，点 **Create publisher**
3. 填 ID / Name / Email。**ID 就是扩展名的前缀**，一旦创建不能改，注册后你的扩展会叫 `<ID>.ros2-one-click`

> 建议 ID 用小写、无空格，例如 `lin`。

### 2. 确认 publisher 与注册值一致

`package.json` 里现在填的是：

```json
"publisher": "LemonLin",
```

这个值**必须和你在 marketplace 注册的 publisher ID 完全一致**，否则 `vsce publish` 会报 `Publisher 'LemonLin' not found`。

如果注册时 marketplace 把它转成了全小写（部分账号会），这里也要跟着改成小写 —— 扩展 ID 会随之变成 `lemonlin.ros2-one-click`，安装目录也会变。

### 3. 生成 Personal Access Token（PAT）

1. <https://dev.azure.com> → 右上角用户头像 → **Personal access tokens** → New Token
2. Organization 选 All accessible organizations
3. **Scopes 选 Custom defined → 勾选 Marketplace → Manage**（只勾这一个就够）
4. 复制生成的 token（只显示一次）

### 4. 建个 Git 仓库并填 repository 字段（已完成）

仓库已建：<https://github.com/LIN1258277/ros2-one-click>，`package.json` 里已补好三个字段，两份 README 里的中英文互链已经恢复成可点击的链接。

> GitHub 用户名（`LIN1258277`）和 publisher ID（`LemonLin`）不一样完全没问题，两个系统互不相干。publisher 决定扩展 ID，GitHub 只决定源码地址。

### 5. 截几张图（已完成）

三张图已放在 `media/screenshots/`：

| 文件 | 内容 | 用在 |
| --- | --- | --- |
| `packages.png` | 软件包列表 + 单击编译悬浮提示 | README 的 Packages view |
| `launch.png` | 启动文件右键菜单 | README 的 Launch view |
| `commands.png` | 常用命令列表 + `ros2-commands.json` | README 的 Saved commands view |

**注意**：图是随仓库走的相对路径（`media/screenshots/xxx.png`）。`vsce publish` 会把它们改写成 `raw.githubusercontent.com/.../master/media/screenshots/xxx.png`，所以**图片必须先 push 到 GitHub，再发布**，否则市场页面上是裂图。

想换图的话，直接覆盖同名文件、保持尺寸一致（宽度 800~1500px 最好），然后重新 package。

---

## 二、发布命令

### 首次发布

```bash
cd tools/ros2-one-click

# 登录（会提示粘贴 PAT，只需一次，凭证会存起来）
npx @vscode/vsce login <你的publisher-id>

# 发布
npx @vscode/vsce publish
```

### 之后更新版本

```bash
npx @vscode/vsce publish patch   # 1.0.0 → 1.0.1，修 bug
npx @vscode/vsce publish minor   # 1.0.0 → 1.1.0，加功能
npx @vscode/vsce publish major   # 1.0.0 → 2.0.0，破坏性变更
```

### 不想登录，直接用 token

```bash
npx @vscode/vsce publish -p <PAT>
```

### 发布前本地自检

```bash
# 打包并看清单，不上传
npx @vscode/vsce package --no-dependencies

# 装一下试试（扩展面板「从 VSIX 安装」选 dist/ 里的文件）
```

> 注意：本机的 `code` 命令行是坏的（任何参数都 core dump），所以本地试装要么用扩展面板「从 VSIX 安装」，要么用 `tools/ros2-one-click/install.sh`。

---

## 三、中英双版说明书怎么安排

市场详情页**只渲染 `README.md` 一个文件**，没有「按用户语言自动切换 README」的机制。所以现在的结构是：

| 文件 | 作用 |
| --- | --- |
| `README.md` | 英文，市场详情页显示的就是它 |
| `README.zh-CN.md` | 中文，随扩展一起发布，中文用户能看到 |

**界面文本已全部改成英文**（命令名、视图名、提示框、状态栏、日志），和英文 README 一致，不会出现「文档英文、界面中文」的割裂。

如果以后想让中文用户看到中文界面，需要官方 i18n 机制，分两层：

1. **静态文本**（命令标题、配置项描述、视图名）：`package.json` 写英文，再加 `package.nls.json`（英文）和 `package.nls.zh-cn.json`（中文），VS Code 按界面语言自动选
2. **运行时文本**（弹窗、状态栏、日志）：用 `vscode.l10n.t()` 包起来，配 `l10n/bundle.l10n.zh-cn.json`

工作量约 130 处字符串。现阶段全英文够用，等真有中文用户提出来再做不迟。

---

## 四、发布后

1. 市场页面首次上线有几分钟延迟，列表里搜不到是正常的
2. 装完后如果活动栏没图标，右键活动栏勾选 `ROS2`
3. 想下架：<https://marketplace.visualstudio.com/manage> 里点 Unpublish（只是隐藏，仍可被旧版本安装），需要彻底删除再点 Remove

---

## 五、发布前检查清单

- [x] `name` = ros2-one-click，`displayName` = ROS2 One Click
- [x] `version` = 1.0.0（首次发布）
- [x] `icon` = media/icon.png（256×256 正方形 PNG）
- [x] `license` = MIT + LICENSE 文件
- [x] `README.md`（英文）、`README.zh-CN.md`（中文）
- [x] `CHANGELOG.md`
- [x] `.vscodeignore` 排除 test/dist/构建脚本
- [x] `vsce package` 校验通过（15 个文件，1018 KB）
- [x] `publisher` = `LemonLin`（**需确认已在 marketplace 注册同名 publisher**）
- [x] 补 `repository` / `bugs` / `homepage` 字段
- [x] 补 3 张截图（`media/screenshots/`，已插入两份 README）
- [ ] **图片先 push 到 GitHub**（否则市场页面裂图）
- [ ] `npx @vscode/vsce login LemonLin` + `publish`

## 六、常见报错

| 报错 | 原因 |
| --- | --- |
| `Publisher 'xxx' not found` | publisher 没注册，或 `package.json` 里的 ID 和注册的不一致 |
| `ERROR The personal access token verification has failed` | PAT 的 scope 没勾 `Marketplace > Manage`，或已过期（默认 30 天） |
| `ERROR Extension is not compatible with Code ^1.xx` | `engines.vscode` 高于当前市场支持的下限，一般不用管 |
| `ERROR Couldn't detect the repository` | README 里有相对链接但没 `repository` 字段（已补，不会再报） |
| `ERROR Icon must be 128x128` | 图标尺寸不对，用 `convert in.png -resize 256x256 out.png` 重做 |
