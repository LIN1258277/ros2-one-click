'use strict';

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const ros2 = require('./ros2');

const LAST_PACKAGES_KEY = 'ros2OneClick.lastPackages';
const BUILD_RECORDS_KEY = 'ros2OneClick.buildRecords';
const ROS2_TERMINAL_NAME = 'ROS2 Shell';
const RELATIVE_TIME_TICK = 30 * 1000;

/** @type {vscode.ExtensionContext} */
let context;
/** @type {vscode.StatusBarItem} */
let statusBar;
/** @type {vscode.Terminal|undefined} */
let ros2Terminal;
let isBuilding = false;
/** @type {PackageTreeProvider|undefined} */
let treeProvider;
/** @type {vscode.TreeView|undefined} */
let treeView;
/** @type {LaunchTreeProvider|undefined} */
let launchProvider;
/** @type {vscode.TreeView|undefined} */
let launchView;
/** 正在运行的 launch：key -> { terminal, item } */
const launchSessions = new Map();
/** @type {CommandTreeProvider|undefined} */
let commandProvider;
/** @type {vscode.TreeView|undefined} */
let commandView;
/** 常用命令的终端：command.id -> { terminal, cmd } */
const commandSessions = new Map();
/** @type {vscode.OutputChannel|undefined} */
let output;
/** @type {NodeJS.Timeout|undefined} */
let clockTimer;

// ---------------------------------------------------------------- 基础工具

function log(message) {
  if (!output) return;
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  output.appendLine(`[${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}] ${message}`);
}

function getConfig() {
  return vscode.workspace.getConfiguration('ros2OneClick');
}

/** 取工作空间根目录；showError 为 true 时失败会弹提示 */
function getWorkspaceRoot(showError = true) {
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
  const root = ros2.findWorkspaceRoot(getConfig().get('workspacePath'), folders);
  if (!root && showError) {
    vscode.window.showErrorMessage(
      'ROS2: Could not locate the workspace. Open the folder containing install/ and build/, or set ros2OneClick.workspacePath.'
    );
  }
  return root;
}

function getRosSetupScript() {
  return ros2.detectRosSetupScript(getConfig().get('rosSetupScript'));
}

function installSetupPath(root) {
  return path.join(root, 'install', 'setup.bash');
}

function hasColcon() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  return dirs.some((dir) => fs.existsSync(path.join(dir, 'colcon')));
}

/** 扫描包，出错时返回空数组，不打断流程 */
function safeScan(root) {
  try {
    return ros2.scanPackages(root);
  } catch (err) {
    console.error('[ros2-one-click] scan packages failed:', err);
    return [];
  }
}

/** 兼容「树节点传对象」和「命令传字符串」两种调用方式 */
function resolvePackageName(arg) {
  if (typeof arg === 'string') return arg;
  if (arg && typeof arg.name === 'string') return arg.name;
  return undefined;
}

/**
 * 跑一个短命命令（pgrep / pkill）。
 * 用 execFile 而不是 exec，不经过 shell：既避免注入，也让 pkill 不会匹配到自己这层包装。
 */
function runProcessTool(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 5000 }, (err, stdout) => {
      resolve({
        ok: !err,
        output: String(stdout || ''),
        spawnError: Boolean(err && typeof err.code === 'string'),
      });
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** pkill -f 的 pattern 是正则，路径里的 . 等字符要转义 */
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 统计命令行匹配 pattern 的进程数 */
async function countRunningProcesses(pattern) {
  if (!pattern) return 0;
  const { ok, output } = await runProcessTool('pgrep', ['-f', pattern]);
  if (!ok) return 0;
  return output.trim().split('\n').filter(Boolean).length;
}

/** 轮询等待进程退出，最多等 totalMs，返回剩下的进程数 */
async function waitForExit(pattern, totalMs, stepMs = 800) {
  if (!pattern) return 0;
  let remaining = await countRunningProcesses(pattern);
  const deadline = Date.now() + totalMs;
  while (remaining > 0 && Date.now() < deadline) {
    await delay(stepMs);
    remaining = await countRunningProcesses(pattern);
  }
  return remaining;
}

// ---------------------------------------------------------------- 收藏

const FAVORITES_KEY = 'ros2OneClick.favorites';

const favorites = {
  packages: new Set(),
  launches: new Set(),
  commands: new Set(),
};

function loadFavorites() {
  const saved = context.workspaceState.get(FAVORITES_KEY, {}) || {};
  favorites.packages = new Set(Array.isArray(saved.packages) ? saved.packages : []);
  favorites.launches = new Set(Array.isArray(saved.launches) ? saved.launches : []);
  favorites.commands = new Set(Array.isArray(saved.commands) ? saved.commands : []);
}

function saveFavorites() {
  context.workspaceState.update(FAVORITES_KEY, {
    packages: [...favorites.packages],
    launches: [...favorites.launches],
    commands: [...favorites.commands],
  });
}

function isFavorite(kind, key) {
  return favorites[kind].has(key);
}

/** 切换收藏，返回切换后的状态 */
function toggleFavorite(kind, key) {
  const set = favorites[kind];
  if (set.has(key)) set.delete(key);
  else set.add(key);
  saveFavorites();
  return set.has(key);
}

/** 收藏的排前面，同类里保持原有顺序 */
function withFavorites(items, kind, keyOf, compare) {
  const set = favorites[kind];
  return [...items].sort((a, b) => {
    const fa = set.has(keyOf(a)) ? 0 : 1;
    const fb = set.has(keyOf(b)) ? 0 : 1;
    if (fa !== fb) return fa - fb;
    return compare ? compare(a, b) : 0;
  });
}

/** 收藏项在名字前加颗星 */
function favoriteLabel(kind, key, label) {
  return favorites[kind].has(key) ? `★ ${label}` : label;
}

// ---------------------------------------------------------------- 侧边栏视图

const STATUS_ICONS = {
  building: () => new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.blue')),
  success: () => new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed')),
  failed: () => new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed')),
  idle: () => new vscode.ThemeIcon('circle-outline'),
};

class PackageTreeProvider {
  constructor() {
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
    /** @type {Array<{name:string, buildType:string, dir:string, relPath:string}>} */
    this.packages = [];
    /** 正在编译的包名 */
    this.running = new Set();
    /** @type {Map<string, {time:number, ok:boolean}>} */
    this.records = new Map();
    this.loadRecords();
  }

  loadRecords() {
    const saved = context.workspaceState.get(BUILD_RECORDS_KEY, {}) || {};
    this.records = new Map();
    for (const [name, value] of Object.entries(saved)) {
      if (value && typeof value.time === 'number') {
        this.records.set(name, { time: value.time, ok: Boolean(value.ok) });
      }
    }
  }

  saveRecords() {
    const plain = {};
    for (const [name, value] of this.records) plain[name] = value;
    context.workspaceState.update(BUILD_RECORDS_KEY, plain);
  }

  /** 重新扫描工作空间里的包 */
  refresh() {
    const root = getWorkspaceRoot(false);
    this.packages = root ? safeScan(root) : [];
    const alive = new Set(this.packages.map((p) => p.name));
    for (const name of [...this.running]) if (!alive.has(name)) this.running.delete(name);
    for (const name of [...this.records.keys()]) if (!alive.has(name)) this.records.delete(name);
    this._onDidChangeTreeData.fire();
    return this.packages;
  }

  /** 只让「多久之前」这类相对时间重新渲染，不重新扫描磁盘 */
  refreshTimes() {
    this._onDidChangeTreeData.fire();
  }

  find(name) {
    return this.packages.find((p) => p.name === name);
  }

  getState(name) {
    if (this.running.has(name)) return { kind: 'building' };
    const record = this.records.get(name);
    if (record) return { kind: record.ok ? 'success' : 'failed', record };
    return { kind: 'idle' };
  }

  markRunning(names) {
    for (const name of names) this.running.add(name);
    for (const name of names) this._onDidChangeTreeData.fire(this.find(name));
  }

  markFinished(names, ok) {
    const now = Date.now();
    for (const name of names) {
      this.running.delete(name);
      this.records.set(name, { time: now, ok });
      this._onDidChangeTreeData.fire(this.find(name));
    }
    this.saveRecords();
  }

  getChildren(element) {
    if (element) return [];
    return withFavorites(
      this.packages,
      'packages',
      (pkg) => pkg.name,
      (a, b) => a.name.localeCompare(b.name)
    );
  }

  getTreeItem(pkg) {
    const item = new vscode.TreeItem(
      favoriteLabel('packages', pkg.name, pkg.name),
      vscode.TreeItemCollapsibleState.None
    );
    item.contextValue = 'ros2Package';

    const state = this.getState(pkg.name);
    const relative = state.record ? ros2.formatRelativeTime(state.record.time) : '';

    if (state.kind === 'building') {
      item.iconPath = STATUS_ICONS.building();
      item.description = 'building…';
    } else if (state.kind === 'success') {
      item.iconPath = STATUS_ICONS.success();
      item.description = relative || 'built';
    } else if (state.kind === 'failed') {
      item.iconPath = STATUS_ICONS.failed();
      item.description = `failed · ${relative}`;
    } else {
      item.iconPath = STATUS_ICONS.idle();
      item.description = 'not built';
    }

    // tooltip
    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**${pkg.name}** · \`${pkg.buildType}\`\n\n`);
    md.appendMarkdown(`Path: \`${pkg.relPath}\`\n\n`);
    if (state.kind === 'building') {
      md.appendMarkdown('Status: building…');
    } else if (state.record) {
      md.appendMarkdown(
        `Last build: ${ros2.formatExactTime(state.record.time)} (${relative})\n\n`
      );
      md.appendMarkdown(`Result: ${state.record.ok ? 'success' : 'failed'}`);
    } else {
      md.appendMarkdown('Never built');
    }
    item.tooltip = md;

    // click to build
    if (!this.running.has(pkg.name) && getConfig().get('clickToBuild', true)) {
      item.command = {
        command: 'ros2OneClick.buildOne',
        title: 'Build',
        arguments: [pkg],
      };
    }

    return item;
  }

  getParent() {
    return undefined;
  }
}

// ---------------------------------------------------------------- 启动文件视图

class LaunchTreeProvider {
  constructor() {
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
    /** @type {Array<object>} */
    this.items = [];
  }

  /** 传进来的 packages 来自 scanPackages，直接复用避免二次扫描 */
  setPackages(packages) {
    this.items = ros2.scanLaunchFiles(packages);
    this._onDidChangeTreeData.fire();
    return this.items;
  }

  refreshItem(key) {
    const item = this.items.find((it) => it.key === key);
    if (item) this._onDidChangeTreeData.fire(item);
  }

  /** 只重排/重绘，不重新扫描磁盘 */
  repaint() {
    this._onDidChangeTreeData.fire();
  }

  isRunning(key) {
    const session = launchSessions.get(key);
    return Boolean(session && session.terminal.exitStatus === undefined);
  }

  find(key) {
    return this.items.find((it) => it.key === key);
  }

  getChildren(element) {
    if (element) return [];
    return withFavorites(
      this.items,
      'launches',
      (item) => item.key,
      (a, b) => (a.pkg !== b.pkg ? a.pkg.localeCompare(b.pkg) : a.name.localeCompare(b.name))
    );
  }

  getTreeItem(item) {
    const node = new vscode.TreeItem(
      favoriteLabel('launches', item.key, item.displayName),
      vscode.TreeItemCollapsibleState.None
    );
    const session = launchSessions.get(item.key);
    const stopping = Boolean(session && session.stopping);
    const running = this.isRunning(item.key);

    if (stopping) {
      node.description = `stopping… · ${item.pkg}`;
      node.iconPath = new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.blue'));
      node.contextValue = 'ros2LaunchStopping';
    } else if (running) {
      node.description = `running · ${item.pkg}`;
      node.iconPath = new vscode.ThemeIcon(
        'circle-filled',
        new vscode.ThemeColor('testing.iconPassed')
      );
      node.contextValue = 'ros2LaunchRunning';
    } else {
      node.description = `${item.pkg} · ${item.format}`;
      node.iconPath = new vscode.ThemeIcon('debug-start', new vscode.ThemeColor('charts.blue'));
      node.contextValue = 'ros2Launch';
    }

    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**${item.name}**\n\n`);
    md.appendMarkdown(`Package: \`${item.pkg}\` · Format: \`${item.format}\`\n\n`);
    if (item.description) md.appendMarkdown(`${item.description}\n\n`);
    md.appendMarkdown(`Path: \`${item.relPath}\`\n\n`);
    if (item.args.length > 0) {
      md.appendMarkdown(`Arguments: ${item.args.map((a) => `\`${a}\``).join(', ')}\n\n`);
    }
    if (stopping) {
      md.appendMarkdown('Shutting down — Gazebo and friends can take a few seconds…');
    } else if (running) {
      md.appendMarkdown(
        'Running. Stop sends SIGINT so the launch system closes every node it started'
      );
    } else {
      md.appendMarkdown('Click to start');
    }
    node.tooltip = md;

    if (!stopping) {
      node.command = {
        command: 'ros2OneClick.launchFile',
        title: 'Start',
        arguments: [item],
      };
    }

    return node;
  }

  getParent() {
    return undefined;
  }
}

// ---------------------------------------------------------------- 常用命令视图

class CommandTreeProvider {
  constructor() {
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
    /** @type {Array<object>} */
    this.items = [];
    this.file = '';
    this.error = '';
  }

  refresh() {
    const root = getWorkspaceRoot(false);
    if (!root) {
      this.items = [];
      this.file = '';
      this.error = '';
      this._onDidChangeTreeData.fire();
      return this.items;
    }
    const result = ros2.readCommandsFile(root);
    this.items = result.commands;
    this.file = result.file;
    this.error = result.error || '';
    if (this.error) log(`Failed to read saved commands: ${this.error}`);
    this._onDidChangeTreeData.fire();
    return this.items;
  }

  find(id) {
    return this.items.find((it) => it.id === id);
  }

  isRunning(id) {
    const session = commandSessions.get(id);
    return Boolean(session && session.running && session.terminal.exitStatus === undefined);
  }

  refreshItem(id) {
    const item = this.find(id);
    if (item) this._onDidChangeTreeData.fire(item);
  }

  /** 只重排/重绘，不重新读文件 */
  repaint() {
    this._onDidChangeTreeData.fire();
  }

  getChildren(element) {
    if (element) return [];
    return withFavorites(this.items, 'commands', (item) => item.id);
  }

  getTreeItem(item) {
    const running = this.isRunning(item.id);
    const node = new vscode.TreeItem(
      favoriteLabel('commands', item.id, item.name),
      vscode.TreeItemCollapsibleState.None
    );

    node.description = item.command;
    node.contextValue = running ? 'ros2CommandRunning' : 'ros2Command';
    node.iconPath = running
      ? new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('testing.iconPassed'))
      : new vscode.ThemeIcon('terminal', new vscode.ThemeColor('charts.blue'));

    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**${item.name}**\n\n`);
    md.appendMarkdown(`\`\`\`bash\n${item.command}\n\`\`\`\n\n`);
    if (item.description) md.appendMarkdown(`${item.description}\n\n`);
    md.appendMarkdown(`Working directory: \`${item.cwd}\`\n\n`);
    md.appendMarkdown(running ? 'Running — click to focus the terminal' : 'Click to run in a terminal');
    node.tooltip = md;

    node.command = {
      command: 'ros2OneClick.runCommand',
      title: 'Run',
      arguments: [item],
    };

    return node;
  }

  getParent() {
    return undefined;
  }
}

// ---------------------------------------------------------------- 状态栏

function updateStatusIdle() {
  if (!getConfig().get('showStatusBar', true)) {
    statusBar.hide();
    return;
  }
  const root = getWorkspaceRoot(false);
  if (!root) {
    statusBar.hide();
    return;
  }
  const count = treeProvider ? treeProvider.packages.length : safeScan(root).length;
  const rosSetup = getRosSetupScript();
  const symlinkOn = getConfig().get('symlinkInstall', true);
  statusBar.text = '$(tools) ROS2 Build';
  statusBar.backgroundColor = undefined;
  statusBar.tooltip = new vscode.MarkdownString(
    [
      '**ROS2 One Click**',
      '',
      `- Workspace: \`${root}\``,
      `- ROS environment: ${rosSetup ? `\`${rosSetup}\`` : 'not detected (set ros2OneClick.rosSetupScript)'}`,
      `- Packages: ${count}`,
      `- Build flags: ${symlinkOn ? '`--symlink-install`' : 'default (no --symlink-install)'}`,
      '',
      'Click to pick packages to build (Ctrl+Alt+B rebuilds the last ones)',
    ].join('\n')
  );
  statusBar.show();
}

function setStatusBuilding(label) {
  statusBar.text = `$(sync~spin) Building ${label}`;
  statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
  statusBar.tooltip = 'colcon build in progress…';
  statusBar.show();
}

// ---------------------------------------------------------------- 终端 / source

/**
 * 保证有一个已经 source 过环境的 ROS2 终端，并刷新到最新 install/setup.bash。
 */
function refreshRos2Terminal(root, show = true) {
  const installSetup = installSetupPath(root);
  if (!fs.existsSync(installSetup)) {
    vscode.window.showWarningMessage(
      `Could not find ${installSetup} — nothing to source yet. Build the workspace once first.`
    );
    return false;
  }

  const rosSetup = getRosSetupScript();
  const sourceInstall = `source "${installSetup}"`;

  if (!ros2Terminal || ros2Terminal.exitStatus !== undefined) {
    ros2Terminal = vscode.window.createTerminal({
      name: ROS2_TERMINAL_NAME,
      cwd: root,
      iconPath: new vscode.ThemeIcon('beaker'),
      isTransient: false,
    });
    if (show) ros2Terminal.show(true);
    const cmds = [];
    if (rosSetup) cmds.push(`source "${rosSetup}"`);
    cmds.push(sourceInstall);
    cmds.push('echo "[ROS2] environment ready"');
    ros2Terminal.sendText(cmds.join(' && '), true);
    log(`Created terminal "${ROS2_TERMINAL_NAME}" and sourced: ${installSetup}`);
  } else {
    if (show) ros2Terminal.show(true);
    ros2Terminal.sendText(
      `${sourceInstall} && echo "[ROS2] environment refreshed to the latest install/setup.bash"`,
      true
    );
    log(`Reused terminal "${ROS2_TERMINAL_NAME}", re-sourced: ${installSetup}`);
  }
  return true;
}

// ---------------------------------------------------------------- launch 启动

/** 兼容两种入参：树节点传对象，命令面板/内部调用传 key 字符串 */
function resolveLaunchItem(arg) {
  if (!launchProvider) return undefined;
  if (arg && typeof arg.key === 'string' && typeof arg.absPath === 'string') return arg;
  if (typeof arg === 'string') return launchProvider.find(arg);
  return undefined;
}

/**
 * 启动一个 launch 文件：建专属终端 → source 环境 → ros2 launch
 * @param {object} item
 * @param {string} [extraArgs] 形如 "use_sim_time:=true"
 */
function startLaunch(item, extraArgs = '') {
  const root = getWorkspaceRoot();
  if (!root) return;

  const existing = launchSessions.get(item.key);
  if (existing && existing.terminal.exitStatus === undefined) {
    existing.terminal.show(true);
    vscode.window.showInformationMessage(
      `ROS2: ${item.name} is already running; switched to its terminal.`
    );
    return;
  }

  const mode = getConfig().get('launchMode', 'file');
  const installed = ros2.installedLaunchPath(root, item.pkg, item.name);
  const installedExists = fs.existsSync(installed);
  const usePackage = mode === 'package' && installedExists;

  if (mode === 'package' && !installedExists) {
    vscode.window.showWarningMessage(
      `ROS2: ${item.pkg} has no launch files installed under install/ yet; launching from the source path instead. Build once to enable package mode.`
    );
  }

  const target = usePackage ? `${item.pkg} ${item.name}` : `"${item.absPath}"`;
  const args = (extraArgs || '').trim();
  const ros2Cmd = `ros2 launch ${target}${args ? ` ${args}` : ''}`;

  const steps = [];
  const rosSetup = getRosSetupScript();
  if (rosSetup) steps.push(`source "${rosSetup}"`);
  const installSetup = installSetupPath(root);
  if (fs.existsSync(installSetup)) steps.push(`source "${installSetup}"`);
  steps.push(ros2Cmd);

  const terminal = vscode.window.createTerminal({
    name: `launch: ${item.displayName}`.slice(0, 64),
    cwd: root,
    iconPath: new vscode.ThemeIcon('rocket'),
    isTransient: false,
  });

  const matchPattern = escapeRegExp(
    usePackage ? `ros2 launch ${item.pkg} ${item.name}` : item.absPath
  );
  launchSessions.set(item.key, { terminal, item, matchPattern });
  terminal.show(true);
  terminal.sendText(steps.join(' && '), true);

  log(`Starting launch: ${item.pkg}/${item.name} (${usePackage ? 'package mode' : 'source path'})`);
  log(`  $ ${steps.join(' && ')}`);
  if (launchProvider) launchProvider.refreshItem(item.key);
}

/**
 * 停止 launch。
 *
 * 关键：不能直接 dispose 终端。关掉终端只会给前台进程发 SIGHUP，
 * ros2 launch 收到 SIGHUP 直接终止，**不会走自己的 shutdown 流程**，
 * 于是它启动的 gazebo 等子进程就成了孤儿，继续占着窗口和端口。
 *
 * 正确做法是发 SIGINT（等同 Ctrl+C）：launch 会捕获它，逐个通知自己启动的
 * 节点退出并等待，gazebo / rviz 都能被正常关掉。
 */
async function stopLaunch(key) {
  const session = launchSessions.get(key);
  if (!session || session.stopping) return;

  const { terminal, item, matchPattern } = session;
  session.stopping = true;
  if (launchProvider) launchProvider.refreshItem(key);
  log(`Stopping launch "${item.name}": sending SIGINT (Ctrl+C)`);

  // 1) 终端里发 Ctrl+C，用户能看到 ^C，前台进程组也会收到 SIGINT
  terminal.sendText('\u0003', false);
  // 2) 再直接给 launch 主体补一枪，防止终端不在前台时 Ctrl+C 没送出去
  if (matchPattern) await runProcessTool('pkill', ['-INT', '-f', matchPattern]);

  // 3) gazebo 这类关闭要好几秒，先给它 8 秒
  let remaining = await waitForExit(matchPattern, 8000);
  if (remaining > 0) {
    log(`${remaining} process(es) still alive, sending SIGTERM`);
    await runProcessTool('pkill', ['-TERM', '-f', matchPattern]);
    remaining = await waitForExit(matchPattern, 3000);
  }
  if (remaining > 0) {
    log(`${remaining} process(es) still alive, sending SIGKILL`);
    await runProcessTool('pkill', ['-KILL', '-f', matchPattern]);
    remaining = await waitForExit(matchPattern, 1500);
  }

  session.stopping = false;
  launchSessions.delete(key);
  if (launchProvider) launchProvider.refreshItem(key);

  if (remaining > 0) {
    log(`${remaining} process(es) survived the stop`);
    vscode.window.showWarningMessage(
      `ROS2: "${item.name}" still has ${remaining} process(es) running. Use "Force close terminal" if needed.`
    );
  } else {
    log(`Stopped "${item.name}"`);
    vscode.window.setStatusBarMessage(`$(check) Stopped ${item.name}`, 4000);
  }
}

/** 只发 Ctrl+C，不检测也不关终端（想自己看输出时用） */
function terminateLaunch(key) {
  const session = launchSessions.get(key);
  if (!session) return;
  session.terminal.show(true);
  session.terminal.sendText('\u0003', false);
  log(`Sent Ctrl+C to launch "${session.item.name}"`);
}

/** 强制关闭终端（SIGINT 都不管用时的兜底） */
function closeLaunchTerminal(key) {
  const session = launchSessions.get(key);
  if (!session) return;
  log(`Force-closed launch terminal "${session.item.name}"`);
  launchSessions.delete(key);
  session.terminal.dispose();
  if (launchProvider) launchProvider.refreshItem(key);
}

// ---------------------------------------------------------------- 常用命令

function resolveCommand(arg) {
  if (!commandProvider) return undefined;
  if (arg && typeof arg.id === 'string' && typeof arg.command === 'string') return arg;
  if (typeof arg === 'string') return commandProvider.find(arg);
  return undefined;
}

/** 命令的工作目录只能是工作空间内的路径，越界就退回根目录 */
function resolveCommandCwd(root, cmd) {
  const rel = (cmd.cwd || '.').trim();
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(root)) return root;
  return fs.existsSync(abs) ? abs : root;
}

/** 一次性把「source 环境 + 命令」发到终端里 */
function sendSavedCommand(terminal, cmd, root) {
  const steps = [];
  const rosSetup = getRosSetupScript();
  if (rosSetup) steps.push(`source "${rosSetup}"`);
  const installSetup = installSetupPath(root);
  if (fs.existsSync(installSetup)) steps.push(`source "${installSetup}"`);

  const prefix = steps.length > 0 ? `${steps.join(' && ')} && ` : '';
  terminal.sendText(`${prefix}${cmd.command}`, true);
  log(`Running saved command "${cmd.name}": ${cmd.command}`);
}

/** 在 session 的终端里执行命令，并把状态标成「运行中」 */
function startInSession(session, cmd, root) {
  session.cmd = cmd;
  session.running = true;
  session.runToken = (session.runToken || 0) + 1;
  sendSavedCommand(session.terminal, cmd, root);
  if (commandProvider) commandProvider.refreshItem(cmd.id);
}

/**
 * 发完 Ctrl+C 之后过一会儿把状态改回「未运行」。
 * 终端会保留，但命令大概率已经被打断；有 shell integration 时结束事件会更早把状态改掉。
 */
function scheduleStopCheck(commandId, session, reason, delayMs = 900) {
  const token = session.runToken;
  setTimeout(() => {
    if (commandSessions.get(commandId) !== session) return;
    if (session.runToken !== token) return; // 期间又执行过一次，别把新状态改掉
    if (!session.running) return;
    session.running = false;
    log(`Command "${session.cmd.name}" stopped (${reason})`);
    if (commandProvider) commandProvider.refreshItem(commandId);
  }, delayMs);
}

async function runSavedCommand(cmd) {
  const root = getWorkspaceRoot();
  if (!root) return;

  const existing = commandSessions.get(cmd.id);
  if (existing && existing.terminal.exitStatus === undefined) {
    existing.terminal.show(true);
    if (!existing.running) {
      // 终端还在、命令已结束 → 直接在里面重跑，不用问
      startInSession(existing, cmd, root);
      return;
    }
    const choice = await vscode.window.showInformationMessage(
      `"${cmd.name}" is still running. Run it again?`,
      'Run again',
      'Just focus'
    );
    if (choice === 'Run again') startInSession(existing, cmd, root);
    return;
  }

  const terminal = vscode.window.createTerminal({
    name: `cmd: ${cmd.name}`.slice(0, 64),
    cwd: resolveCommandCwd(root, cmd),
    iconPath: new vscode.ThemeIcon('terminal'),
    isTransient: false,
  });
  const session = { terminal, cmd, running: false, runToken: 0 };
  commandSessions.set(cmd.id, session);
  terminal.show(true);
  startInSession(session, cmd, root);
}

function closeCommandTerminal(cmd) {
  const session = commandSessions.get(cmd.id);
  if (!session) return;
  commandSessions.delete(cmd.id);
  session.terminal.dispose();
  if (commandProvider) commandProvider.refreshItem(cmd.id);
  log(`Closed command terminal "${cmd.name}"`);
}

async function pickCommand(placeHolder) {
  if (!commandProvider || commandProvider.items.length === 0) {
    vscode.window.showWarningMessage('ROS2: No saved commands yet. Add one first.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    commandProvider.items.map((item) => ({
      label: item.name,
      description: item.command,
      item,
    })),
    { placeHolder, matchOnDescription: true }
  );
  return picked ? picked.item : undefined;
}

/** 两步输入：命令 → 名字（名字留空自动推断） */
async function promptCommandFields(initial) {
  const command = await vscode.window.showInputBox({
    title: initial ? 'Edit saved command' : 'Add saved command',
    prompt: 'The command to run. You do not need to source anything, the extension sources for you.',
    value: initial ? initial.command : '',
    placeHolder: 'e.g. ros2 run teleop_twist_keyboard teleop_twist_keyboard',
    ignoreFocusOut: true,
    validateInput: (value) => (value && value.trim() ? undefined : 'Command cannot be empty'),
  });
  if (command === undefined) return undefined;

  const name = await vscode.window.showInputBox({
    title: 'Name this command',
    prompt: 'Shown in the sidebar. Leave empty to derive it from the command.',
    value: initial ? initial.name : '',
    placeHolder: ros2.suggestCommandName(command),
    ignoreFocusOut: true,
  });
  if (name === undefined) return undefined;

  return {
    command: command.trim(),
    name: (name.trim() || ros2.suggestCommandName(command)).slice(0, 80),
  };
}

function saveCommands(root, commands, message) {
  const file = ros2.writeCommandsFile(root, commands);
  commandProvider.refresh();
  log(`${message} → ${file}`);
  vscode.window.setStatusBarMessage(`$(check) ${message}`, 4000);
}

async function cmdAddCommand(initialText) {
  const root = getWorkspaceRoot();
  if (!root) return;
  const fields = await promptCommandFields(
    typeof initialText === 'string' && initialText.trim() ? { command: initialText.trim(), name: '' } : undefined
  );
  if (!fields) return;

  const commands = [
    ...commandProvider.items,
    { id: ros2.makeCommandId(), name: fields.name, command: fields.command, cwd: '.', description: '' },
  ];
  saveCommands(root, commands, `Added saved command "${fields.name}"`);
}

async function cmdAddCommandFromSelection() {
  const editor = vscode.window.activeTextEditor;
  const selected = editor ? editor.document.getText(editor.selection).trim() : '';
  if (!selected) {
    vscode.window.showWarningMessage('ROS2: Select the command text in the editor first.');
    return;
  }
  await cmdAddCommand(selected);
}

async function cmdEditCommand(arg) {
  const item = resolveCommand(arg) || (await pickCommand('Pick a command to edit'));
  if (!item) return;
  const root = getWorkspaceRoot();
  if (!root) return;

  const fields = await promptCommandFields(item);
  if (!fields) return;

  const commands = commandProvider.items.map((cmd) =>
    cmd.id === item.id ? { ...cmd, name: fields.name, command: fields.command } : cmd
  );
  saveCommands(root, commands, `Updated saved command "${fields.name}"`);
}

async function cmdDeleteCommand(arg) {
  const item = resolveCommand(arg) || (await pickCommand('Pick a command to delete'));
  if (!item) return;
  const root = getWorkspaceRoot();
  if (!root) return;

  const confirm = await vscode.window.showWarningMessage(
    `Delete saved command "${item.name}"?`,
    { modal: true },
    'Delete'
  );
  if (confirm !== 'Delete') return;

  const commands = commandProvider.items.filter((cmd) => cmd.id !== item.id);
  saveCommands(root, commands, `Deleted saved command "${item.name}"`);
}

async function cmdRunCommand(arg) {
  const item = resolveCommand(arg) || (await pickCommand('Pick a saved command to run'));
  if (!item) return;
  await runSavedCommand(item);
}

async function cmdStopCommand(arg) {
  const item = resolveCommand(arg);
  if (item) {
    closeCommandTerminal(item);
    return;
  }
  const running = [...commandSessions.values()]
    .filter((session) => session.terminal.exitStatus === undefined)
    .map((session) => session.cmd);
  if (running.length === 0) {
    vscode.window.showInformationMessage('ROS2: No running command terminals.');
    return;
  }
  const picked = await vscode.window.showQuickPick(
    running.map((cmd) => ({ label: cmd.name, description: cmd.command, cmd })),
    { placeHolder: 'Pick a command to close' }
  );
  if (picked) closeCommandTerminal(picked.cmd);
}

/** 快捷发 Ctrl+C：停掉命令本身，终端留着看输出 */
function cmdTerminateCommand(arg) {
  const item = resolveCommand(arg);
  if (!item) return;
  const session = commandSessions.get(item.id);
  if (!session || session.terminal.exitStatus !== undefined || !session.running) {
    vscode.window.showWarningMessage(`ROS2: "${item.name}" is not running.`);
    return;
  }
  session.terminal.show(true);
  session.terminal.sendText('\u0003', false);
  log(`Sent Ctrl+C to saved command "${item.name}"`);
  // 关键：安排一次状态回退，否则绿灯一直亮着，看着像还在跑
  scheduleStopCheck(item.id, session, 'Ctrl+C');
  vscode.window.setStatusBarMessage(`$(check) Sent Ctrl+C to "${item.name}"`, 3000);
}

/** 从树节点的字段特征判断它属于哪个列表 */
function resolveFavoriteTarget(arg) {
  if (!arg || typeof arg !== 'object') return undefined;
  if (typeof arg.id === 'string' && typeof arg.command === 'string') {
    return { kind: 'commands', key: arg.id, label: arg.name };
  }
  if (typeof arg.key === 'string' && typeof arg.absPath === 'string') {
    return { kind: 'launches', key: arg.key, label: arg.name };
  }
  if (typeof arg.name === 'string' && typeof arg.dir === 'string') {
    return { kind: 'packages', key: arg.name, label: arg.name };
  }
  return undefined;
}

/** 收藏 / 取消收藏，收藏项会在各自区域置顶 */
function cmdToggleFavorite(arg) {
  const target = resolveFavoriteTarget(arg);
  if (!target) {
    vscode.window.showWarningMessage('ROS2: Right-click an item in the sidebar to favorite it.');
    return;
  }
  const on = toggleFavorite(target.kind, target.key);
  if (treeProvider) treeProvider.refreshTimes();
  if (launchProvider) launchProvider.repaint();
  if (commandProvider) commandProvider.repaint();
  log(`${on ? 'Favorited' : 'Unfavorited'} ${target.label} (${target.kind})`);
  vscode.window.setStatusBarMessage(
    `$(star-full) ${on ? 'Pinned to top' : 'Unpinned'}: ${target.label}`,
    3500
  );
}

/** 切换 colcon build 是否带 --symlink-install，写进工作空间设置 */
async function cmdToggleSymlink() {
  const config = vscode.workspace.getConfiguration('ros2OneClick');
  const current = config.get('symlinkInstall', true);
  await config.update('symlinkInstall', !current, vscode.ConfigurationTarget.Workspace);
  const text = !current ? '--symlink-install enabled' : '--symlink-install disabled';
  log(`colcon build ${text}`);
  vscode.window.setStatusBarMessage(`$(check) ${text}`, 4000);
  updateStatusIdle();
}

async function cmdCopyCommand(arg) {
  const item = resolveCommand(arg);
  if (!item) return;
  await vscode.env.clipboard.writeText(item.command);
  vscode.window.setStatusBarMessage('$(check) Command copied to clipboard', 3000);
}

async function cmdRefreshCommands() {
  const commands = commandProvider.refresh();
  vscode.window.setStatusBarMessage(`$(check) ${commands.length} saved command(s)`, 4000);
}

async function cmdOpenCommandsFile() {
  const root = getWorkspaceRoot(false);
  if (!root) return;
  const file = ros2.commandsFilePath(root);
  if (!fs.existsSync(file)) {
    ros2.writeCommandsFile(root, commandProvider.items);
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  await vscode.window.showTextDocument(doc);
}

// ---------------------------------------------------------------- 编译任务

function runBuildTask(cwd, commandLine, label) {
  return new Promise((resolve, reject) => {
    const taskId = `ros2build-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const definition = { type: 'ros2-helper', taskId };
    const execution = new vscode.ShellExecution(commandLine, { cwd });
    const task = new vscode.Task(
      definition,
      vscode.TaskScope.Workspace,
      label,
      'ros2-helper',
      execution
    );

    task.presentationOptions = {
      reveal: vscode.TaskRevealKind.Always,
      panel: vscode.TaskPanelKind.Dedicated,
      clear: true,
      showReuseMessage: false,
      focus: false,
      echo: true,
    };

    const disposable = vscode.tasks.onDidEndTaskProcess((event) => {
      const def = event.execution.task.definition || {};
      if (def.type === 'ros2-helper' && def.taskId === taskId) {
        disposable.dispose();
        resolve(typeof event.exitCode === 'number' ? event.exitCode : -1);
      }
    });

    vscode.tasks.executeTask(task).then(undefined, (err) => {
      disposable.dispose();
      reject(err);
    });
  });
}

/**
 * 核心流程：拼命令 → 跑任务 → 更新树状态 → 成功后 source
 * @param {string} root
 * @param {string[]} packages
 * @param {boolean} all
 * @param {{mode?: 'select'|'up-to'}} [opts]
 */
async function build(root, packages, all = false, opts = {}) {
  const mode = opts.mode === 'up-to' ? 'up-to' : 'select';

  if (isBuilding) {
    vscode.window.showWarningMessage('ROS2: A build is already running. Wait for it to finish.');
    return;
  }
  if (!hasColcon()) {
    vscode.window.showErrorMessage(
      'ROS2: colcon not found on PATH. Install colcon-common-extensions.'
    );
    return;
  }

  const targets = all
    ? (treeProvider && treeProvider.packages.length
        ? treeProvider.packages.map((p) => p.name)
        : safeScan(root).map((p) => p.name))
    : packages;

  const symlinkOn =
    opts.symlink !== undefined ? opts.symlink : getConfig().get('symlinkInstall', true);
  const extraArgs = [
    symlinkOn ? '--symlink-install' : '',
    (getConfig().get('extraBuildArgs') || '').trim(),
  ]
    .filter(Boolean)
    .join(' ');
  const colconCmd = ros2.buildColconCommand({ packages, all, mode, extraArgs });
  const rosSetup = getRosSetupScript();
  const commandLine = rosSetup ? `source "${rosSetup}" && ${colconCmd}` : colconCmd;

  const label = all ? 'all-packages' : packages.join('_');
  const displayName = all ? `all ${targets.length} packages` : packages.join(', ');

  isBuilding = true;
  if (treeProvider) treeProvider.markRunning(targets);
  if (treeView) treeView.message = `Building ${displayName}…`;
  setStatusBuilding(displayName);
  log(`Build started: ${displayName}`);
  log(`  $ ${commandLine}`);
  log(`  Working directory: ${root}`);
  const startedAt = Date.now();

  let exitCode = -1;
  try {
    exitCode = await runBuildTask(root, commandLine, label);
  } catch (err) {
    vscode.window.showErrorMessage(
      `ROS2: Failed to start the build task: ${err && err.message ? err.message : err}`
    );
    log(`Task failed to start: ${err && err.message ? err.message : err}`);
  } finally {
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
    log(`Build finished: ${displayName}, exit code ${exitCode}, took ${seconds}s`);
    isBuilding = false;
    if (treeProvider) treeProvider.markFinished(targets, exitCode === 0);
    if (treeView) treeView.message = undefined;
    updateStatusIdle();
  }

  if (exitCode === 0) {
    if (getConfig().get('autoSourceAfterBuild', true)) {
      refreshRos2Terminal(root, true);
    }
    vscode.window.setStatusBarMessage(`$(check) colcon build finished: ${displayName}`, 6000);
  } else if (exitCode !== -1) {
    vscode.window.showErrorMessage(`ROS2: colcon build failed (exit code ${exitCode}). See the terminal output.`);
  }
}

// ---------------------------------------------------------------- 命令实现

async function cmdBuildPackage() {
  const root = getWorkspaceRoot();
  if (!root) return;

  const packages = safeScan(root);
  if (packages.length === 0) {
    vscode.window.showWarningMessage(`ROS2: No package.xml found under ${root}.`);
    return;
  }

  const last = context.workspaceState.get(LAST_PACKAGES_KEY, []);
  const items = packages.map((pkg) => ({
    label: pkg.name,
    description: pkg.buildType,
    detail: pkg.relPath === '.' ? root : pkg.relPath,
    picked: Array.isArray(last) && last.includes(pkg.name),
    pkg,
  }));

  const picked = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    placeHolder: `Pick packages to build (multi-select) · ${packages.length} total`,
    matchOnDescription: true,
    matchOnDetail: true,
    ignoreFocusOut: true,
  });

  if (!picked || picked.length === 0) return;

  const names = picked.map((item) => item.pkg.name).filter(ros2.isValidPackageName);
  if (names.length === 0) return;

  await context.workspaceState.update(LAST_PACKAGES_KEY, names);
  await build(root, names, false);
}

/** 侧边栏单击 / 行内按钮：编译单个包 */
async function cmdBuildOne(arg) {
  const name = resolvePackageName(arg);
  if (!name) {
    // 没有上下文参数（例如误从命令面板触发）时退回选择流程
    await cmdBuildPackage();
    return;
  }
  if (!ros2.isValidPackageName(name)) return;

  const root = getWorkspaceRoot();
  if (!root) return;
  if (!safeScan(root).some((p) => p.name === name)) {
    vscode.window.showWarningMessage(`ROS2: Package ${name} not found; rescanned.`);
    if (treeProvider) treeProvider.refresh();
    return;
  }
  await context.workspaceState.update(LAST_PACKAGES_KEY, [name]);
  await build(root, [name], false);
}

/** 右键：连同依赖一起编译（改 msg/srv 后用） */
async function cmdBuildUpTo(arg) {
  const name = resolvePackageName(arg);
  if (!name) {
    await cmdBuildPackage();
    return;
  }
  if (!ros2.isValidPackageName(name)) return;

  const root = getWorkspaceRoot();
  if (!root) return;
  await context.workspaceState.update(LAST_PACKAGES_KEY, [name]);
  await build(root, [name], false, { mode: 'up-to' });
}

async function cmdBuildLast() {
  const root = getWorkspaceRoot();
  if (!root) return;

  const last = context.workspaceState.get(LAST_PACKAGES_KEY, []);
  if (!Array.isArray(last) || last.length === 0) {
    await cmdBuildPackage();
    return;
  }

  const existing = new Set(safeScan(root).map((p) => p.name));
  const missing = last.filter((name) => !existing.has(name));
  if (missing.length > 0) {
    vscode.window.showWarningMessage(
      `ROS2: These packages no longer exist (${missing.join(', ')}). Pick again.`
    );
    await cmdBuildPackage();
    return;
  }
  await build(root, last, false);
}

async function cmdBuildAll() {
  const root = getWorkspaceRoot();
  if (!root) return;
  await build(root, [], true);
}

async function cmdRevealPackage(arg) {
  const name = resolvePackageName(arg);
  const dir = typeof arg === 'object' && arg && typeof arg.dir === 'string' ? arg.dir : undefined;
  const target = dir || (() => {
    const root = getWorkspaceRoot();
    if (!root) return undefined;
    const pkg = safeScan(root).find((p) => p.name === name);
    return pkg && pkg.dir;
  })();
  if (!target) {
    vscode.window.showWarningMessage('ROS2: Could not find that package directory.');
    return;
  }
  await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(target));
}

async function cmdOpenRos2Terminal() {
  const root = getWorkspaceRoot();
  if (!root) return;
  refreshRos2Terminal(root, true);
}

async function cmdSourceHere() {
  const root = getWorkspaceRoot();
  if (!root) return;
  const terminal = vscode.window.activeTerminal;
  if (!terminal) {
    vscode.window.showWarningMessage('ROS2: No active terminal. Open one with Ctrl+` first.');
    return;
  }
  const installSetup = installSetupPath(root);
  if (!fs.existsSync(installSetup)) {
    vscode.window.showWarningMessage(`Could not find ${installSetup}. Build once first.`);
    return;
  }
  const rosSetup = getRosSetupScript();
  const cmds = [];
  if (rosSetup) cmds.push(`source "${rosSetup}"`);
  cmds.push(`source "${installSetup}"`);
  terminal.sendText(cmds.join(' && '), true);
}

/** 包和 launch 一起刷新，避免两处各扫一遍磁盘 */
function refreshAll() {
  const packages = treeProvider ? treeProvider.refresh() : [];
  if (launchProvider) launchProvider.setPackages(packages);
  updateStatusIdle();
  return packages;
}

async function cmdRefreshPackages() {
  const root = getWorkspaceRoot();
  if (!root) return;
  const packages = refreshAll();
  const launchCount = launchProvider ? launchProvider.items.length : 0;
  vscode.window.setStatusBarMessage(
    `$(check) Found ${packages.length} packages, ${launchCount} launch files`,
    4000
  );
  log(`Rescanned: ${packages.length} packages, ${launchCount} launch files`);
}

async function pickLaunchFile() {
  if (!launchProvider || launchProvider.items.length === 0) {
    vscode.window.showWarningMessage('ROS2: No launch files found.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    launchProvider.items.map((item) => ({
      label: item.name,
      description: `${item.pkg} · ${item.format}`,
      detail: item.description || item.relPath,
      item,
    })),
    {
      placeHolder: `Pick a launch file · ${launchProvider.items.length} total`,
      matchOnDescription: true,
      matchOnDetail: true,
    }
  );
  return picked ? picked.item : undefined;
}

async function cmdLaunchFile(arg) {
  const item = resolveLaunchItem(arg);
  if (item) {
    startLaunch(item);
    return;
  }
  const picked = await pickLaunchFile();
  if (picked) startLaunch(picked);
}

async function cmdLaunchWithArgs(arg) {
  const item = resolveLaunchItem(arg) || (await pickLaunchFile());
  if (!item) return;

  const placeHolder = item.args.length
    ? `Available arguments: ${item.args.join(', ')}`
    : 'e.g. use_sim_time:=true';
  const input = await vscode.window.showInputBox({
    prompt: `Extra arguments for ${item.name}`,
    placeHolder,
    value: '',
    ignoreFocusOut: true,
  });
  if (input === undefined) return;
  startLaunch(item, input.trim());
}

async function cmdStopLaunch(arg) {
  const item = resolveLaunchItem(arg);
  if (item) {
    await stopLaunch(item.key);
    return;
  }
  const running = [...launchSessions.values()].map((session) => session.item);
  if (running.length === 0) {
    vscode.window.showInformationMessage('ROS2: No launch is running.');
    return;
  }
  const picked = await vscode.window.showQuickPick(
    running.map((it) => ({ label: it.name, description: it.pkg, item: it })),
    { placeHolder: 'Pick a launch to stop' }
  );
  if (picked) await stopLaunch(picked.item.key);
}

async function cmdTerminateLaunch(arg) {
  const item = resolveLaunchItem(arg);
  if (!item) return;
  terminateLaunch(item.key);
}

async function cmdCloseLaunchTerminal(arg) {
  const item = resolveLaunchItem(arg);
  if (!item) return;
  closeLaunchTerminal(item.key);
}

async function cmdRefreshLaunches() {
  const packages = refreshAll();
  const count = launchProvider ? launchProvider.items.length : 0;
  vscode.window.setStatusBarMessage(`$(check) Found ${count} launch files`, 4000);
  log(`Rescanned launches: ${count} files (${packages.length} packages)`);
}

async function cmdRevealLaunch(arg) {
  const item = resolveLaunchItem(arg);
  if (!item) return;
  await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(item.absPath));
}

function cmdShowLog() {
  if (output) output.show(true);
}

// ---------------------------------------------------------------- 生命周期

/** 监听 .vscode/ros2-commands.json，用户手改后自动刷新视图 */
function watchCommandsFile() {
  const root = getWorkspaceRoot(false);
  if (!root) return undefined;

  const rel = ros2.COMMANDS_FILE.split(path.sep).join('/');
  const pattern = new vscode.RelativePattern(vscode.Uri.file(root), rel);
  const watcher = vscode.workspace.createFileSystemWatcher(pattern);

  const reload = () => {
    if (!commandProvider) return;
    commandProvider.refresh();
    if (commandView) {
      commandView.message = commandProvider.error
        ? `Saved commands file has a problem: ${commandProvider.error}`
        : undefined;
    }
    log('Saved commands file changed, reloaded');
  };

  watcher.onDidChange(reload);
  watcher.onDidCreate(reload);
  watcher.onDidDelete(reload);
  return watcher;
}

function activate(extensionContext) {
  context = extensionContext;

  output = vscode.window.createOutputChannel('ROS2 One Click');
  context.subscriptions.push(output);

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'ros2OneClick.buildPackage';
  context.subscriptions.push(statusBar);

  loadFavorites();

  treeProvider = new PackageTreeProvider();
  treeProvider.refresh();

  launchProvider = new LaunchTreeProvider();
  launchProvider.setPackages(treeProvider.packages);

  commandProvider = new CommandTreeProvider();
  commandProvider.refresh();

  log('=== ROS2 One Click activated ===');
  log(`Extension path: ${context.extensionPath}`);
  log(`Workspace root: ${getWorkspaceRoot(false) || '(not found)'}`);
  log(`ROS environment: ${getRosSetupScript() || '(not detected)'}`);
  log(
    `Found ${treeProvider.packages.length} packages, ${launchProvider.items.length} launch files, ${commandProvider.items.length} saved commands`
  );
  if (commandProvider.file) log(`Saved commands file: ${commandProvider.file}`);

  treeView = vscode.window.createTreeView('ros2OneClick.packages', {
    treeDataProvider: treeProvider,
    showCollapseAll: false,
  });
  context.subscriptions.push(treeView);

  launchView = vscode.window.createTreeView('ros2OneClick.launches', {
    treeDataProvider: launchProvider,
    showCollapseAll: false,
  });
  context.subscriptions.push(launchView);

  commandView = vscode.window.createTreeView('ros2OneClick.commands', {
    treeDataProvider: commandProvider,
    showCollapseAll: false,
  });
  context.subscriptions.push(commandView);
  if (commandProvider.error) {
    commandView.message = `Saved commands file has a problem: ${commandProvider.error}`;
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('ros2OneClick.buildPackage', cmdBuildPackage),
    vscode.commands.registerCommand('ros2OneClick.buildLast', cmdBuildLast),
    vscode.commands.registerCommand('ros2OneClick.buildAll', cmdBuildAll),
    vscode.commands.registerCommand('ros2OneClick.buildOne', cmdBuildOne),
    vscode.commands.registerCommand('ros2OneClick.buildUpTo', cmdBuildUpTo),
    vscode.commands.registerCommand('ros2OneClick.revealPackage', cmdRevealPackage),
    vscode.commands.registerCommand('ros2OneClick.openRos2Terminal', cmdOpenRos2Terminal),
    vscode.commands.registerCommand('ros2OneClick.sourceHere', cmdSourceHere),
    vscode.commands.registerCommand('ros2OneClick.refreshPackages', cmdRefreshPackages),
    vscode.commands.registerCommand('ros2OneClick.showLog', cmdShowLog),
    vscode.commands.registerCommand('ros2OneClick.launchFile', cmdLaunchFile),
    vscode.commands.registerCommand('ros2OneClick.launchWithArgs', cmdLaunchWithArgs),
    vscode.commands.registerCommand('ros2OneClick.stopLaunch', cmdStopLaunch),
    vscode.commands.registerCommand('ros2OneClick.terminateLaunch', cmdTerminateLaunch),
    vscode.commands.registerCommand('ros2OneClick.closeLaunchTerminal', cmdCloseLaunchTerminal),
    vscode.commands.registerCommand('ros2OneClick.terminateCommand', cmdTerminateCommand),
    vscode.commands.registerCommand('ros2OneClick.toggleSymlink', cmdToggleSymlink),
    vscode.commands.registerCommand('ros2OneClick.toggleFavorite', cmdToggleFavorite),
    vscode.commands.registerCommand('ros2OneClick.refreshLaunches', cmdRefreshLaunches),
    vscode.commands.registerCommand('ros2OneClick.revealLaunch', cmdRevealLaunch),
    vscode.commands.registerCommand('ros2OneClick.runCommand', cmdRunCommand),
    vscode.commands.registerCommand('ros2OneClick.addCommand', cmdAddCommand),
    vscode.commands.registerCommand('ros2OneClick.addCommandFromSelection', cmdAddCommandFromSelection),
    vscode.commands.registerCommand('ros2OneClick.editCommand', cmdEditCommand),
    vscode.commands.registerCommand('ros2OneClick.deleteCommand', cmdDeleteCommand),
    vscode.commands.registerCommand('ros2OneClick.stopCommand', cmdStopCommand),
    vscode.commands.registerCommand('ros2OneClick.copyCommand', cmdCopyCommand),
    vscode.commands.registerCommand('ros2OneClick.refreshCommands', cmdRefreshCommands),
    vscode.commands.registerCommand('ros2OneClick.openCommandsFile', cmdOpenCommandsFile)
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      refreshAll();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('ros2OneClick')) updateStatusIdle();
    }),
    // 用户手动关掉终端时，同步树上的运行状态
    vscode.window.onDidCloseTerminal((terminal) => {
      for (const [key, session] of [...launchSessions]) {
        if (session.terminal === terminal) {
          launchSessions.delete(key);
          log(`Launch terminal closed: ${session.item.pkg}/${session.item.name}`);
          if (launchProvider) launchProvider.refreshItem(key);
        }
      }
      for (const [id, session] of [...commandSessions]) {
        if (session.terminal === terminal) {
          commandSessions.delete(id);
          log(`Command terminal closed: ${session.cmd.name}`);
          if (commandProvider) commandProvider.refreshItem(id);
        }
      }
    })
  );

  // 命令执行结束时（Ctrl+C、正常退出都算）把绿灯灭掉。
  // shell integration 不是每个终端都有，所以这条只是"更快"的路径，另有兜底定时器。
  if (typeof vscode.window.onDidEndTerminalShellExecution === 'function') {
    context.subscriptions.push(
      vscode.window.onDidEndTerminalShellExecution((event) => {
        for (const [id, session] of [...commandSessions]) {
          if (session.terminal !== event.terminal || !session.running) continue;
          session.running = false;
          log(`Command "${session.cmd.name}" finished, exit code ${event.exitCode}`);
          if (commandProvider) commandProvider.refreshItem(id);
        }
      })
    );
  }

  // 手动编辑 .vscode/ros2-commands.json 后自动重新加载
  const watcher = watchCommandsFile();
  if (watcher) context.subscriptions.push(watcher);

  // 让「N 分钟前」保持新鲜；只在视图可见时才刷新
  clockTimer = setInterval(() => {
    if (treeView && treeView.visible && treeProvider) treeProvider.refreshTimes();
  }, RELATIVE_TIME_TICK);
  context.subscriptions.push(
    new vscode.Disposable(() => {
      if (clockTimer) clearInterval(clockTimer);
    })
  );

  updateStatusIdle();
}

function deactivate() {
  if (clockTimer) {
    clearInterval(clockTimer);
    clockTimer = undefined;
  }
  // 终端留给用户，不主动关闭
}

module.exports = { activate, deactivate };
