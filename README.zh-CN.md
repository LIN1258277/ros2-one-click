# ROS2 One Click（中文说明）

英文说明见 [README.md](README.md)（随扩展一起发布）。

> 扩展的**界面文本是英文**（命令名、按钮、提示框、日志），这份文档是中文使用说明。两者对照着看即可。

在 VS Code 侧边栏里完成 ROS 2 的日常操作：**软件包点一下就编译、launch 文件点一下就启动、自己的常用命令存下来点一下就执行**，每一步都自动 source 好环境，省掉手敲 `colcon build --packages-select xxx` 和 `source install/setup.bash`。

不依赖任何 npm 包，纯 JS 实现。

---

## 1. 安装

### 从市场安装（推荐）

VS Code 扩展面板（`Ctrl+Shift+X`）搜索 **ROS2 One Click**，或打开市场页面点 Install。

### 自己改代码时

```bash
# 出 vsix（纯 Python，不需要 npm / vsce）
python3 tools/ros2-one-click/build_vsix.py
# 或者直接复制到扩展目录，改完 Reload Window 即生效
bash tools/ros2-one-click/install.sh
```

两种方式是同一个扩展 ID，只能留一个；切换前先卸载旧版本。

### 装完应该看到

- 左侧活动栏多出一个机器人图标，标题 `ROS2`
- 左下角状态栏出现 `ROS2 Build`

**看不到图标时依次检查：**

1. 是否真的执行过 `Reload Window`（只点关闭窗口再开不算，要重载扩展宿主）
2. 右键活动栏的空白处 → 在弹出的列表里勾选 `ROS2`
3. `Ctrl+Shift+X` 打开扩展面板，搜 `ros2 one click`，应能看到 ROS2 One Click
4. `Ctrl+Shift+P` 搜 `ROS2`，能搜到 10 条命令 → 说明扩展已经加载成功，只是图标被折叠了
5. `Ctrl+Shift+U` 打开输出面板，下拉选 `ROS2 One Click`，里面会有「已激活 / 扫描到 21 个包」的日志

### 升级后报 `No view is registered with id: ros2OneClick.launches`

这是**新旧版本目录共存**导致的：VS Code 扫到了 0.2.0 的代码并激活了它，但 `extensions.json` 里还记着 0.1.0 的清单。于是代码要注册「启动文件」视图、清单里却没有这个视图，就报这个错。

确认：

```bash
ls -d ~/.vscode/extensions/*ros2*
```

如果同时出现 `-0.1.0` 和 `-0.2.0` 两个目录，删掉旧的，并把 `extensions.json` 里对应的条目改成新版本（`version`、`location.path`、`relativeLocation` 三处），再 `Reload Window`。

用 `install.sh` 安装时无需担心，脚本会自动清掉所有旧版本目录；从 vsix 安装则可能留下旧目录，**升级前先在扩展面板卸载旧版**最省事。



---

## 2. 侧边栏：软件包

点开左侧的 `ROS2` 图标，会列出工作空间里所有包（自动扫描 `package.xml`，21 个包一个不少）：

```
● learning_action        ament_python   未编译
✓ learning_node          ament_python   5 分钟前
✗ learning_topic         ament_python   失败 · 刚刚
◐ learning_service       ament_python   编译中…
```

![软件包列表](media/screenshots/packages.png)

### 状态图标

| 图标 | 颜色 | 含义 |
| --- | --- | --- |
| `○` 空心圆 | 灰 | 还没编译过 |
| `◐` 旋转 | 蓝 | 正在编译 |
| `✓` 实心勾 | 绿 | 上次编译成功，右侧是「多久之前」 |
| `✗` 叉 | 红 | 上次编译失败，右侧是「失败 · 多久之前」 |

右侧的时间会自动走：`刚刚` → `5 分钟前` → `14:32` → `昨天 22:15` → `3 天前` → `3月2日 08:05`。鼠标悬停能看到精确到秒的编译时间和包的目录、构建类型。

### 操作

| 操作 | 效果 |
| --- | --- |
| **单击包名** | 直接编译这一个包（`colcon build --packages-select <包>`） |
| 行内 `▶` 按钮 | 同上（关闭了单击编译时用这个） |
| 行内 `↑` 按钮 / 右键「连同依赖一起编译」 | `colcon build --packages-up-to <包>`，改 `msg`/`srv` 或 `learning_interface` 后用这个，会把依赖它的包一起重编 |
| 右键「在资源管理器中显示」 | 在左侧文件树里定位到这个包的目录 |
| 标题栏 `▷▷` 按钮 | 编译全部包 |
| 标题栏 `↻` 按钮 | 重新扫描包列表 |

编译时会显示编译进度，完成后自动刷新对应行的图标和时间，**并自动 source 最新环境到 `ROS2 Shell` 终端**。

### 收藏置顶

右键任意包 → **「收藏 / 取消收藏（置顶）」**，收藏的包会排到列表最前，名字前带一颗 `★`。三个列表（软件包、启动文件、常用命令）都支持，收藏记录按工作空间保存，重启 VS Code 还在。

包一多的时候（你有 21 个），把常用的三五个收藏起来，就不用每次翻列表了。

---

## 3. 侧边栏：启动文件

同一个 ROS2 面板里还有第二个列表「启动文件」，自动扫描所有包里的 `*.launch.py` / `*.launch.xml` / `*.launch.yaml`。你工作空间里有 25 个，一个不漏：

```
▶ simple                 learning_launch · py
▶ parameters             learning_launch · py
● load_urdf_into_gazebo  运行中 · learning_gazebo
```

| 操作 | 效果 |
| --- | --- |
| **单击文件名** | 新建一个 `launch: xxx` 终端，source 好环境后执行 `ros2 launch ...` |
| 行内 `▶` 按钮 | 同上 |
| 行内 `⏹` / 右键「停止 launch」 | 发 Ctrl+C（SIGINT），让 launch 逐个关掉它启动的节点（gazebo、rviz 一起退） |
| 右键「发送 Ctrl+C」 | 同上，但不做进程检测，纯手动 |
| 右键「强制关闭终端」 | 直接关终端，兜底用 |
| 右键「带参数启动…」 | 弹输入框，可填 `use_sim_time:=true` 这类参数 |
| 右键「在资源管理器中显示」 | 定位到该文件 |
| 右键「收藏 / 取消收藏」 | 收藏的 launch 置顶显示，名字前带 ★ |

悬停能看到包名、格式、文件头注释，以及**这个 launch 声明了哪些启动参数**（解析 `DeclareLaunchArgument` 得到），不用翻代码就知道能传什么。

![启动文件的右键菜单](media/screenshots/launch.png)

运行中的 launch 图标变绿色实心圆，右侧标注「运行中」。每个 launch 都在**独立终端**里跑，互不干扰，可以同时开 gazebo 和 rviz；重复点同一个不会开第二个终端，而是切过去。

### 停止时发生了什么

点 `⏹` 不会直接关终端，而是**发 SIGINT（等同 Ctrl+C）**，让 `ros2 launch` 走它自己的 shutdown 流程，逐个通知 gazebo、rviz、robot_state_publisher 退出并等待。期间图标显示「停止中…」，检测到进程真的退干净才回到空闲态。

为什么不能用关终端的方式：关闭终端只会给前台进程发 **SIGHUP**，`ros2 launch` 收到 SIGHUP 会**直接终止，不走 cleanup 流程**，它启动的 gazebo 就成了孤儿——窗口还在、端口还占着，下次启动直接撞车。这个坑实测过：`gz sim server` 的父进程会变成 systemd（PPID=1 的收养态），确认是孤儿。

关不干净时插件会自动升级信号：SIGINT → 等 8 秒 → SIGTERM → 等 3 秒 → SIGKILL，全过程写进日志。真遇到 SIGKILL 都不理的，右键「强制关闭终端」。

### 两种启动方式

配置项 `ros2OneClick.launchMode` 决定用哪种：

| 值 | 实际命令 | 适用场景 |
| --- | --- | --- |
| `file`（默认） | `ros2 launch /abs/path/simple.launch.py` | **改完 launch 立刻生效**，不用重新 colcon build |
| `package` | `ros2 launch learning_launch simple.launch.py` | 走 `install/` 里的副本，与官方用法一致，但必须先编译 |

默认用 `file`，因为调 launch 文件时最烦的就是"改一行、等编译、再跑"。如果某个包的 launch 还没安装到 `install/`，即使配成 `package` 也会自动回退到源码路径并提示你。

---

## 4. 侧边栏：常用命令

第三个列表「常用命令」，专门对付那种**每次都要新开终端手敲一遍**的指令——比如键盘控制小车。

```
▶ 键盘控制小车     ros2 run teleop_twist_keyboard teleop_twist_keyboard
▶ 列出所有话题     ros2 topic list -t
▶ 列出所有节点     ros2 node list
```

已经预置了 4 条常用示例（键盘控制、话题列表、节点列表、TF 树），不需要的右键删掉即可。

![常用命令与对应的 JSON 文件](media/screenshots/commands.png)

| 操作 | 效果 |
| --- | --- |
| **单击命令名** | 新建 `cmd: xxx` 终端，source 好环境后执行 |
| 行内 `▶` 按钮 | 同上 |
| 行内 `⏹` 按钮（运行中才出现） | 发 Ctrl+C 停掉命令本身，终端保留看输出 |
| 右键「编辑常用命令…」 | 改命令内容或名字 |
| 右键「复制命令文本」 | 拷到剪贴板，方便贴到别的地方 |
| 右键「关闭命令终端」 | 停掉这条命令的终端 |
| 右键「收藏 / 取消收藏」 | 收藏的命令置顶显示 |
| 标题栏 `+` | 添加新命令 |
| 标题栏 `{}` | 直接打开 JSON 文件手改 |

### 添加的两种方式

**方式一**：点标题栏 `+`，先输入命令，再输入名字（名字留空会自动从命令推断，比如 `/ros2 run <pkg> <exe>/` 就取 `exe` 当名字）。

**方式二**：在编辑器里选中一行命令，`Ctrl+Shift+P` → `ROS2: 把选中内容加为常用命令`。这个更快——看到别人给的命令直接选中存下来。

### 命令存在哪

存在工作空间的 **`.vscode/ros2-commands.json`**，是个普通 JSON：

```json
{
  "version": 1,
  "commands": [
    {
      "id": "demo-teleop",
      "name": "键盘控制小车",
      "command": "ros2 run teleop_twist_keyboard teleop_twist_keyboard",
      "cwd": ".",
      "description": "用键盘发 cmd_vel 控制小车移动"
    }
  ]
}
```

这么做而不是塞进 VS Code 的私有存储，是因为**你能直接编辑它**：手改保存后视图会自动刷新（插件挂了文件监听），也能备份、复制给同学、跟着项目一起走。`cwd` 是相对工作空间根的路径，想让某条命令在特定包的目录里跑就填包名。

### 终端行为

每条命令有**自己的专属终端**（名字 `cmd: xxx`），互不打架，可以同时跑键盘控制和话题监听。

运行中的命令图标是绿色实心圆。点 `⏹` 发完 Ctrl+C 后，图标约 1 秒内变回普通图标——终端保留，但状态已标为「未运行」，不会让你误以为还在跑。如果是命令自己跑完的（比如 `ros2 topic list`），VS Code 的 shell integration 会立刻把图标改掉。

再点同一条时：

- 如果它**还在运行** → 问一句「要重新执行吗？」，防止手滑启动第二个 `teleop_twist_keyboard` 给小车发乱指令
- 如果**终端还开着但命令已停** → 直接在同一个终端里重跑，不啰嗦

---

## 5. 命令面板与快捷键

`Ctrl+Shift+P` → 搜 `ROS2`：

| 命令 | 说明 |
| --- | --- |
| `ROS2: 选择包并编译` | 弹列表选包（支持多选） |
| `ROS2: 重新编译上次的包` | 不再弹列表，直接编上次的 |
| `ROS2: 编译全部包` | `colcon build` |
| `ROS2: 打开已 source 的 ROS2 终端` | 开一个已 source 好环境的终端 |
| `ROS2: 在当前终端 source 最新环境` | 对任意已打开的终端补一次 source |
| `ROS2: 刷新包列表` | 重新扫描 |
| `ROS2: 显示运行日志` | 打开输出面板，查看每次编译用的是什么命令、耗时、退出码 |
| `ROS2: 启动该 launch 文件` | 弹列表选一个 launch 启动 |
| `ROS2: 带参数启动…` | 选 launch + 填参数后启动 |
| `ROS2: 停止 launch` | 列出正在运行的 launch，选一个停掉（发 SIGINT 并检测进程） |
| `ROS2: 发送 Ctrl+C（停节点，保留终端）` | 只发信号，不做检测 |
| `ROS2: 强制关闭 launch 终端` | 直接关终端，兜底 |
| `ROS2: 刷新启动文件列表` | 重新扫描 launch 文件 |
| `ROS2: 执行常用命令` | 弹列表选一条执行 |
| `ROS2: 添加常用命令…` | 输入命令 + 名字 |
| `ROS2: 把选中内容加为常用命令` | 编辑器里选中命令后一键存下来 |
| `ROS2: 编辑常用命令…` | 修改命令内容或名字 |
| `ROS2: 删除常用命令` | 删掉一条 |
| `ROS2: 复制命令文本` | 拷到剪贴板 |
| `ROS2: 关闭命令终端` | 停掉命令的专属终端 |
| `ROS2: 终止命令（发送 Ctrl+C）` | 给命令的终端发 Ctrl+C，终端保留 |
| `ROS2: 切换 --symlink-install` | 一键开关编译时的 `--symlink-install` |
| `ROS2: 刷新常用命令列表` | 重新读 JSON 文件 |
| `ROS2: 打开 ros2-commands.json` | 直接手改配置文件 |
| `ROS2: 收藏 / 取消收藏（置顶）` | 让某一项排到它所在列表的最前面 |

| 快捷键 | 动作 |
| --- | --- |
| `Ctrl+Alt+B` | 重新编译上次的包 |
| `Ctrl+Alt+Shift+B` | 弹列表选包编译 |

---

## 6. 配置项

`Ctrl+,` 搜 `ros2OneClick`：

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `ros2OneClick.workspacePath` | 空（自动探测） | 工作空间根目录，即含 `install/`、`build/` 的那一层 |
| `ros2OneClick.extraBuildArgs` | 空 | 追加参数，如 `--symlink-install` |
| `ros2OneClick.rosSetupScript` | 空（自动探测） | 底层 ROS 的 setup.bash，可只填 `jazzy` |
| `ros2OneClick.autoSourceAfterBuild` | `true` | 编译成功后是否自动 source |
| `ros2OneClick.showStatusBar` | `true` | 是否显示状态栏按钮 |
| `ros2OneClick.clickToBuild` | `true` | 是否单击包名即编译（怕误触可关掉，改用行内 ▶） |
| `ros2OneClick.symlinkInstall` | `true` | colcon build 是否带 `--symlink-install`。开着的话 Python 包改完代码不用重编译，直接 `ros2 run` 就是新代码 |
| `ros2OneClick.launchMode` | `file` | launch 启动方式：`file` 用源码绝对路径（改完立刻生效），`package` 用 `ros2 launch <包名> <文件>`（需先编译） |

建议在本工作空间的 `.vscode/settings.json` 里加：

```json
{
  "ros2OneClick.extraBuildArgs": "--symlink-install"
}
```

`--symlink-install` 对 Python 包很划算：改 `.py` 不用重新编译，直接 `ros2 run` 就是新代码。

---

## 7. 原理和一个必须知道的限制

```
单击包 → colcon build --packages-select <包>（VS Code Task，能拿到退出码）
              ↓ 退出码 0
        记录时间戳到 workspaceState，刷新树上的 ✓ 和「5 分钟前」
              ↓
        向 ROS2 Shell 终端 sendText：source install/setup.bash
              ↓
        该终端里 ros2 run / ros2 launch 直接可用
```

**限制：`source` 只对执行它的那个 shell 生效。**

VS Code 每个终端都是独立进程，环境变量不互通。所以插件采用"一个专职 `ROS2 Shell` 终端"的策略：编译完就把环境刷到那个终端里。

对于**已经开着**的旧终端（比如正在里面跑 `ros2 run` 的窗口），环境不会自己变——在那边按 `Ctrl+Shift+P` → `ROS2: 在当前终端 source 最新环境`，或退出重开。

编译记录（时间 + 成功/失败）存在 `workspaceState` 里，按工作空间隔离，重启 VS Code 后仍在。

launch 的链路则是：

```
单击 launch 文件 → 新建终端（名字 launch: xxx，每个 launch 一个，互不干扰）
              ↓
        source /opt/ros/<distro>/setup.bash
        source install/setup.bash
              ↓
        ros2 launch <目标> [可选参数]
              ↓
        launch 进程跑在这个终端里 → 关掉终端即等于 kill
```

因为 launch 常常是长时间运行的（gazebo、rviz、一堆节点），所以它不复用 `ROS2 Shell`，而是独占终端——这样你编译、跑节点、跑 launch 三者互不抢终端。插件里维护了一份 `key → terminal` 的映射，用来判断"是不是已经在运行"以及"该关哪个终端"。

停止走的是 SIGINT 而不是关终端（原因见第 3 节）：`pkill -f "<launch 命令>"` 精确定位到这次启动的 launch 主体，先 SIGINT 再按需升级，避免把 gazebo 留成孤儿。

常用命令同理，但它多一层：命令内容存在 `.vscode/ros2-commands.json`，插件监听这个文件，你手改一下保存，侧边栏立刻跟着变。执行时拼出来的命令是：

```
source /opt/ros/<distro>/setup.bash && source install/setup.bash && <你存的命令>
```

所以你在命令里**不需要自己写 source**，写 `ros2 run xxx` 就行。

---

## 8. 目录结构与二次开发

```
tools/ros2-one-click/
├── package.json          # 扩展清单：视图、命令、菜单、快捷键、配置项
├── media/ros2.svg        # 活动栏图标
├── COLCON_IGNORE         # 让 colcon 跳过这个目录
├── install.sh            # 改完代码跑一下，复制到 ~/.vscode/extensions
├── build_vsix.py         # 打包成 .vsix（纯 Python，不依赖 node/npm/vsce）
├── dist/                 # 打包产物
├── test/                 # 冒烟测试，不会被装进扩展
│   ├── fake-vscode.js    # 假的 vscode API，让扩展能在纯 Node 下跑起来
│   ├── run-test.js       # 端到端：编译参数、停止 launch、Ctrl+C
│   └── run-test-favorites.js  # 绿灯熄灭、收藏置顶
├── src/
│   ├── ros2.js           # 纯逻辑：探测 ROS/工作空间、扫描包与 launch、读写命令、拼命令
│   └── extension.js      # VS Code 集成：三个树视图、状态栏、任务、终端、日志
└── .vscode/launch.json   # 按 F5 起调试宿主
```

插件还会在你**工作空间**里生成并维护一个文件（不在扩展目录里）：

```
<工作空间>/.vscode/ros2-commands.json    # 常用命令，可以直接手改，改完视图自动刷新
```

### 改了代码以后

| 目的 | 命令 |
| --- | --- |
| 自己用，最快 | `bash tools/ros2-one-click/install.sh` → Reload Window |
| 重新出包发给别人 | `python3 tools/ros2-one-click/build_vsix.py` → 产物在 `dist/` |

`build_vsix.py` 干的事其实很朴素：`.vsix` 就是一个 zip，里面三个东西——

```
[Content_Types].xml     # OPC 规范的内容类型声明（扩展名不带点）
extension.vsixmanifest  # 扩展身份：Id / Publisher / Version / 引擎版本 / 资产路径
extension/              # 扩展本体，就是 package.json + src + media
```

脚本生成后会自动自检：manifest 里的 Id/Publisher/Version 是否和 `package.json` 一致、`Assets` 指向的文件是否真的在包里、`[Content_Types].xml` 是否覆盖了所有出现过的扩展名。三项都过才会打印「自检通过」并返回 0。

想加功能（比如保存自动编译、`ros2 launch` 快捷入口、右键新建包），逻辑写 `ros2.js`、界面写 `extension.js`，改完重载窗口即可，不用重新打包。
