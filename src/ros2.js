'use strict';

/**
 * 纯 Node 逻辑：不依赖 vscode 模块，方便单独测试。
 * 负责：探测 ROS 发行版 / 探测工作空间根目录 / 扫描包 / 拼 colcon 命令。
 */

const fs = require('fs');
const path = require('path');

/** 递归扫描时直接跳过的目录（避免扫进 build/install 里的 CMake 缓存） */
const IGNORED_DIRS = new Set([
  'build',
  'install',
  'log',
  'node_modules',
  '__pycache__',
  '.git',
  '.svn',
  '.hg',
  '.venv',
  'venv',
  '.vscode',
  '.vscode-test',
  '.idea',
]);

/** 发行版优先级：越靠前越优先 */
const DISTRO_PREFERENCE = ['jazzy', 'kilted', 'iron', 'humble', 'rolling', 'foxy', 'galactic'];

/** 扫描的最大递归深度，防止误入很深的目录 */
const MAX_DEPTH = 8;

/**
 * 从 /opt/ros 下探测可用的发行版，返回发行版名（如 jazzy）
 * @param {string} [rosRoot='/opt/ros']
 * @returns {string|null}
 */
function detectRosDistro(rosRoot = '/opt/ros') {
  let entries = [];
  try {
    entries = fs.readdirSync(rosRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  const available = entries
    .filter((e) => e.isDirectory() || e.isSymbolicLink())
    .map((e) => e.name)
    .filter((name) => fs.existsSync(path.join(rosRoot, name, 'setup.bash')));

  if (available.length === 0) return null;
  for (const preferred of DISTRO_PREFERENCE) {
    if (available.includes(preferred)) return preferred;
  }
  return available[0];
}

/**
 * 找到底层 ROS 的 setup.bash
 * @param {string} [override] 用户配置的路径，优先使用
 * @returns {string} 找不到时返回空字符串
 */
function detectRosSetupScript(override) {
  const custom = (override || '').trim();
  if (custom) {
    // 用户可能只填了发行版名，例如 "jazzy"
    if (!custom.includes('/')) {
      const candidate = path.join('/opt/ros', custom, 'setup.bash');
      if (fs.existsSync(candidate)) return candidate;
    }
    if (fs.existsSync(custom)) return custom;
  }

  const distro = process.env.ROS_DISTRO || detectRosDistro();
  if (!distro) return '';
  const p = path.join('/opt/ros', distro, 'setup.bash');
  return fs.existsSync(p) ? p : '';
}

/**
 * 解析 package.xml 里的包名和构建类型
 * @param {string} file
 * @returns {{name: string, buildType: string}|null}
 */
function parsePackageXml(file) {
  let xml;
  try {
    xml = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  // 去掉 XML 注释，避免匹配到被注释掉的 <name>
  const clean = xml.replace(/<!--[\s\S]*?-->/g, '');
  const nameMatch = clean.match(/<name>\s*([^<\s]+)\s*<\/name>/);
  if (!nameMatch) return null;
  const typeMatch = clean.match(/<build_type>\s*([^<\s]+)\s*<\/build_type>/);
  return {
    name: nameMatch[1],
    buildType: typeMatch ? typeMatch[1] : 'unknown',
  };
}

/**
 * 递归扫描工作空间里的所有 ROS2 包。
 * 会跳过 build/install/log，也会跳过带 COLCON_IGNORE 的目录（和 colcon 行为一致）。
 * @param {string} root 工作空间根目录
 * @returns {Array<{name: string, buildType: string, dir: string, relPath: string}>}
 */
function scanPackages(root) {
  /** @type {Array<{name: string, buildType: string, dir: string, relPath: string}>} */
  const found = [];

  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH) return;

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    // colcon 的约定：目录里有 COLCON_IGNORE 就整棵子树忽略
    if (entries.some((e) => e.isFile() && e.name === 'COLCON_IGNORE')) return;

    const pkgXml = entries.find((e) => e.isFile() && e.name === 'package.xml');
    if (pkgXml) {
      const info = parsePackageXml(path.join(dir, 'package.xml'));
      if (info) {
        found.push({
          name: info.name,
          buildType: info.buildType,
          dir,
          relPath: path.relative(root, dir) || '.',
        });
      }
      // 一个目录即一个包，不再往里钻
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.')) continue;
      walk(path.join(dir, entry.name), depth + 1);
    }
  };

  walk(root, 0);
  found.sort((a, b) => a.name.localeCompare(b.name));
  return found;
}

/**
 * 判断某个目录是不是「像工作空间根」：有 install/ 或 build/，或者有 src/ 目录
 * @param {string} dir
 */
function looksLikeWorkspace(dir) {
  try {
    const hasInstall = fs.existsSync(path.join(dir, 'install'));
    const hasBuild = fs.existsSync(path.join(dir, 'build'));
    const hasSrc = fs.existsSync(path.join(dir, 'src'));
    if (hasInstall || hasBuild) return true;
    // 只有 src 还算不上工作空间根，但也比乱猜好
    return hasSrc;
  } catch {
    return false;
  }
}

/**
 * 定位工作空间根目录。
 * 顺序：用户显式配置 > 有 install/build 的目录（含向上找 3 层）> 含 src 的目录 > 第一个工作区文件夹
 * @param {string} explicit 配置项 ros2OneClick.workspacePath
 * @param {string[]} folders 当前打开的文件夹列表
 * @returns {string|null}
 */
function findWorkspaceRoot(explicit, folders = []) {
  const custom = (explicit || '').trim();
  if (custom) return fs.existsSync(custom) ? custom : null;

  // 1) 直接命中带 install/build 的文件夹，或者其祖先目录
  for (const folder of folders) {
    let dir = folder;
    for (let i = 0; i < 4 && dir && dir !== path.dirname(dir); i += 1) {
      if (fs.existsSync(path.join(dir, 'install')) || fs.existsSync(path.join(dir, 'build'))) {
        return dir;
      }
      dir = path.dirname(dir);
    }
  }

  // 2) 含 src/ 的文件夹
  for (const folder of folders) {
    if (fs.existsSync(path.join(folder, 'src'))) return folder;
  }

  // 3) 退化：第一个文件夹
  return folders[0] || null;
}

/**
 * 拼 colcon build 命令
 * @param {{packages?: string[], all?: boolean, mode?: 'select'|'up-to', extraArgs?: string}} opts
 *   mode: select → --packages-select；up-to → --packages-up-to（连同依赖一起编）
 * @returns {string}
 */
function buildColconCommand({ packages = [], all = false, mode = 'select', extraArgs = '' }) {
  const parts = ['colcon', 'build'];
  if (!all && packages.length > 0) {
    const flag = mode === 'up-to' ? '--packages-up-to' : '--packages-select';
    parts.push(flag, ...packages);
  }
  const extra = (extraArgs || '').trim();
  if (extra) parts.push(extra);
  return parts.join(' ');
}

/** 包名合法性校验，防止把奇怪的东西塞进命令行 */
function isValidPackageName(name) {
  return /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name || '');
}

// ---------------------------------------------------------------- launch 文件

const LAUNCH_FILE_RE = /\.launch\.(py|xml|ya?ml)$/i;

function isLaunchFile(fileName) {
  return LAUNCH_FILE_RE.test(fileName || '');
}

/** 返回 py / xml / yaml */
function launchFormat(fileName) {
  const matched = (fileName || '').match(LAUNCH_FILE_RE);
  if (!matched) return '';
  const ext = matched[1].toLowerCase();
  if (ext === 'py') return 'py';
  if (ext === 'xml') return 'xml';
  return 'yaml';
}

/** simple.launch.py → simple */
function launchDisplayName(fileName) {
  return (fileName || '').replace(LAUNCH_FILE_RE, '');
}

/**
 * 从 launch 文件里提取「声明的启动参数」和文件头注释，用于 tooltip。
 * @param {string} absPath
 * @param {string} format py | xml | yaml
 * @returns {{args: string[], description: string}}
 */
function parseLaunchMeta(absPath, format) {
  let text = '';
  try {
    text = fs.readFileSync(absPath, 'utf8');
  } catch {
    return { args: [], description: '' };
  }

  const args = [];
  if (format === 'py') {
    for (const matched of text.matchAll(/DeclareLaunchArgument\(\s*['"]([^'"]+)['"]/g)) {
      args.push(matched[1]);
    }
  } else if (format === 'xml') {
    for (const matched of text.matchAll(/<arg\b[^>]*\bname\s*=\s*["']([^"']+)["']/g)) {
      args.push(matched[1]);
    }
  } else {
    for (const matched of text.matchAll(/^\s*-\s*arg:\s*['"]?([A-Za-z0-9_]+)['"]?/gm)) {
      args.push(matched[1]);
    }
  }

  // 描述：文件头 25 行里第一条像样的注释
  let description = '';
  for (const line of text.split('\n').slice(0, 25)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('#')) continue;
    const body = trimmed.replace(/^#+\s*/, '').trim();
    if (body && !/^[-=*#\s]+$/.test(body)) {
      description = body;
      break;
    }
  }

  return { args: [...new Set(args)], description };
}

/**
 * 扫描所有包里的 launch 文件。
 * 查两个位置：包根目录、以及包根下的 launch/ 目录。
 * @param {Array<{name:string, dir:string}>} packages scanPackages 的结果
 * @returns {Array<object>}
 */
function scanLaunchFiles(packages) {
  const result = [];

  for (const pkg of packages) {
    const searchDirs = [path.join(pkg.dir, 'launch'), pkg.dir];
    const seen = new Set();

    for (const dir of searchDirs) {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !isLaunchFile(entry.name)) continue;
        const absPath = path.join(dir, entry.name);
        if (seen.has(absPath)) continue;
        seen.add(absPath);

        const format = launchFormat(entry.name);
        const meta = parseLaunchMeta(absPath, format);
        result.push({
          key: `${pkg.name}::${entry.name}`,
          name: entry.name,
          displayName: launchDisplayName(entry.name),
          format,
          pkg: pkg.name,
          dir: pkg.dir,
          absPath,
          relPath: path.relative(pkg.dir, absPath),
          args: meta.args,
          description: meta.description,
        });
      }
    }
  }

  result.sort((a, b) => {
    if (a.pkg !== b.pkg) return a.pkg.localeCompare(b.pkg);
    return a.name.localeCompare(b.name);
  });
  return result;
}

/**
 * 判断某个 launch 文件是否已被安装到 install/<pkg>/share/<pkg>/launch/
 * @param {string} workspaceRoot
 * @param {string} pkgName
 * @param {string} fileName
 */
function installedLaunchPath(workspaceRoot, pkgName, fileName) {
  return path.join(workspaceRoot, 'install', pkgName, 'share', pkgName, 'launch', fileName);
}

// ---------------------------------------------------------------- 常用命令

/** 常用命令存成工作空间里的可见文件，方便手改 / 备份 / 分享 */
const COMMANDS_FILE = path.join('.vscode', 'ros2-commands.json');

function commandsFilePath(workspaceRoot) {
  return path.join(workspaceRoot, COMMANDS_FILE);
}

function makeCommandId() {
  return `c${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * 给命令起个默认名字：ros2 run <pkg> <exe> 取 exe，ros2 launch 取「包 文件」
 * @param {string} command
 */
function suggestCommandName(command) {
  const text = (command || '').trim();
  if (!text) return '未命名命令';
  const run = text.match(/ros2\s+run\s+(\S+)\s+(\S+)/);
  if (run) return run[2];
  const launch = text.match(/ros2\s+launch\s+(\S+)\s+(\S+)/);
  if (launch) return `${launch[1]} ${launch[2]}`.replace(/\.launch\.\w+$/, '');
  return text.length > 32 ? `${text.slice(0, 32)}…` : text;
}

/** 把文件里的一条记录补全成规范结构；无效返回 null */
function normalizeCommand(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const command = typeof raw.command === 'string' ? raw.command.trim() : '';
  if (!command) return null;
  const name =
    typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : suggestCommandName(command);
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : makeCommandId(),
    name,
    command,
    cwd: typeof raw.cwd === 'string' && raw.cwd.trim() ? raw.cwd.trim() : '.',
    description: typeof raw.description === 'string' ? raw.description.trim() : '',
  };
}

/**
 * 读取常用命令文件。
 * 文件不存在算正常情况（返回空列表），格式错误会带回 error 让上层提示。
 * @param {string} workspaceRoot
 * @returns {{commands: Array<object>, file: string, error?: string}}
 */
function readCommandsFile(workspaceRoot) {
  const file = commandsFilePath(workspaceRoot);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { commands: [], file };
    return { commands: [], file, error: `读取失败：${err.message}` };
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    return { commands: [], file, error: `JSON 解析失败：${err.message}` };
  }

  // 同时兼容 { commands: [...] } 和直接是数组两种写法
  const list = Array.isArray(data) ? data : data && data.commands;
  if (!Array.isArray(list)) {
    return { commands: [], file, error: '格式不对：需要有 commands 数组' };
  }
  return { commands: list.map(normalizeCommand).filter(Boolean), file };
}

/**
 * 写回常用命令文件（自动创建 .vscode 目录）
 * @param {string} workspaceRoot
 * @param {Array<object>} commands
 */
function writeCommandsFile(workspaceRoot, commands) {
  const file = commandsFilePath(workspaceRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = { version: 1, commands };
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return file;
}

/** 补零 */
function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * 把时间戳格式化成好读的相对时间，用于侧边栏「上次编译」。
 * 1 分钟内 → 刚刚；1 小时内 → N 分钟前；当天 → HH:MM；昨天 → 昨天 HH:MM；
 * 7 天内 → N 天前；同年 → M月D日 HH:MM；更早 → YYYY-MM-DD
 * @param {number|null|undefined} ts 毫秒时间戳
 * @param {number} [now] 当前时间戳，便于测试
 * @returns {string} 无有效时间时返回空字符串
 */
function formatRelativeTime(ts, now = Date.now()) {
  if (!ts || typeof ts !== 'number' || !Number.isFinite(ts)) return '';

  const diff = now - ts;
  if (diff < 0) return '刚刚'; // 时钟回拨之类的异常情况
  if (diff < 60 * 1000) return '刚刚';

  const minutes = Math.floor(diff / (60 * 1000));
  if (minutes < 60) return `${minutes} 分钟前`;

  const then = new Date(ts);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const hhmm = `${pad2(then.getHours())}:${pad2(then.getMinutes())}`;

  if (ts >= startOfToday) return hhmm;
  if (ts >= startOfYesterday) return `昨天 ${hhmm}`;

  const days = Math.floor((startOfToday - ts) / (24 * 60 * 60 * 1000));
  if (days < 7) return `${days + 1} 天前`;
  if (then.getFullYear() === today.getFullYear()) {
    return `${then.getMonth() + 1}月${then.getDate()}日 ${hhmm}`;
  }
  return `${then.getFullYear()}-${pad2(then.getMonth() + 1)}-${pad2(then.getDate())}`;
}

/** 格式化完整的日期时间，用于 tooltip */
function formatExactTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
    d.getMinutes()
  )}:${pad2(d.getSeconds())}`;
}

module.exports = {
  IGNORED_DIRS,
  detectRosDistro,
  detectRosSetupScript,
  parsePackageXml,
  scanPackages,
  findWorkspaceRoot,
  looksLikeWorkspace,
  buildColconCommand,
  isValidPackageName,
  formatRelativeTime,
  formatExactTime,
  isLaunchFile,
  launchFormat,
  launchDisplayName,
  parseLaunchMeta,
  scanLaunchFiles,
  installedLaunchPath,
  COMMANDS_FILE,
  commandsFilePath,
  makeCommandId,
  suggestCommandName,
  normalizeCommand,
  readCommandsFile,
  writeCommandsFile,
};
