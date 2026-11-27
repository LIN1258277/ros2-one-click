/* 端到端验证：编译 symlink 选项、launch 停止链路、常用命令 Ctrl+C */
const Module = require('module');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const FakePath = path.join(__dirname, 'fake-vscode.js');
const fake = require(FakePath);
const state = fake.__state;
const store = fake.__store;
const WS = fake.__WS;

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === 'vscode') return FakePath;
  return originalResolve.call(this, request, ...args);
};

// EXT_DIR 指到已安装的扩展目录，可验证打包后的产物；不设则测源码
const EXT = process.env.EXT_DIR
  ? path.join(process.env.EXT_DIR, 'src/extension.js')
  : path.join(__dirname, '../src/extension.js');
const ext = require(EXT);

const CMD_FILE = path.join(WS, '.vscode', 'ros2-commands.json');
const backup = fs.existsSync(CMD_FILE) ? fs.readFileSync(CMD_FILE, 'utf8') : null;

const ctx = {
  subscriptions: [],
  extensionPath: path.join(__dirname, '..'),
  workspaceState: {
    get(key, def) {
      return store['__state_' + key] !== undefined ? store['__state_' + key] : def;
    },
    update(key, value) {
      store['__state_' + key] = value;
      return Promise.resolve();
    },
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pgrep(pattern) {
  try {
    const out = execFileSync('pgrep', ['-f', pattern], { encoding: 'utf8' });
    return out.trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

(async () => {
  if (fs.existsSync(CMD_FILE)) fs.unlinkSync(CMD_FILE);
  ext.activate(ctx);

  const pkgView = state.treeViews['ros2OneClick.packages'];
  const launchView = state.treeViews['ros2OneClick.launches'];
  const cmdView = state.treeViews['ros2OneClick.commands'];
  console.log('视图:', Object.keys(state.treeViews).join(', '), '| 注册命令:', state.commands.size);

  console.log('\n== 1. 默认编译带 --symlink-install ==');
  store.__fakeTaskOnly = true;
  const pkg = pkgView.provider.getChildren().find((p) => p.name === 'learning_node');
  state.executedCommands.length = 0;
  await state.commands.get('ros2OneClick.buildOne')(pkg);
  const cmd1 = state.executedCommands.find((c) => c.name === 'task').arg.cmd;
  console.log('   ', cmd1.split('&& ').pop());

  console.log('\n== 2. 关掉 symlink 后再编译 ==');
  await state.commands.get('ros2OneClick.toggleSymlink')();
  console.log('    配置现在为:', store.symlinkInstall);
  state.executedCommands.length = 0;
  await state.commands.get('ros2OneClick.buildOne')(pkg);
  const cmd2 = state.executedCommands.find((c) => c.name === 'task').arg.cmd;
  console.log('   ', cmd2.split('&& ').pop());

  await state.commands.get('ros2OneClick.toggleSymlink')(); // 恢复
  console.log('    恢复后:', store.symlinkInstall);

  console.log('\n== 3. launch 停止：真实进程验证 ==');
  store.launchMode = 'package';
  const simple = launchView.provider.getChildren().find((i) => i.name === 'simple.launch.py');
  await state.commands.get('ros2OneClick.launchFile')(simple);
  const term = state.terminals[state.terminals.length - 1];
  console.log('    启动命令:', term.sent[term.sent.length - 1].split('&& ').pop());

  // 造一个命令行完全匹配的假进程（argv[0] 改成 ros2 launch ...）
  const decoy = spawn('bash', ['-c', 'exec -a "ros2 launch learning_launch simple.launch.py" sleep 120'], {
    detached: true,
    stdio: 'ignore',
  });
  decoy.unref();
  await sleep(600);
  console.log('    假进程 PID:', pgrep('ros2 launch learning_launch').join(',') || '(没找到)');

  const stoppingPromise = state.commands.get('ros2OneClick.stopLaunch')(simple);
  const stoppingNode = launchView.provider.getTreeItem(simple);
  console.log('    停止中的节点:', JSON.stringify({
    icon: stoppingNode.iconPath.id,
    description: stoppingNode.description,
    contextValue: stoppingNode.contextValue,
    hasCommand: Boolean(stoppingNode.command),
  }));

  await stoppingPromise;
  await sleep(300);

  console.log('    停止后剩余进程:', pgrep('ros2 launch learning_launch').length);
  const afterNode = launchView.provider.getTreeItem(simple);
  console.log('    停止后节点:', JSON.stringify({
    icon: afterNode.iconPath.id,
    description: afterNode.description,
    contextValue: afterNode.contextValue,
  }));
  console.log('    终端收到的最后一条:', JSON.stringify(term.sent[term.sent.length - 1]));

  console.log('\n== 4. 常用命令的 Ctrl+C ==');
  state.inputBoxQueue.push('ros2 run teleop_twist_keyboard teleop_twist_keyboard', '键盘控制');
  await state.commands.get('ros2OneClick.addCommand')();
  const cmdItem = cmdView.provider.getChildren()[0];
  await state.commands.get('ros2OneClick.runCommand')(cmdItem);

  const runningNode = cmdView.provider.getTreeItem(cmdItem);
  console.log('    运行中 contextValue:', runningNode.contextValue);

  const cmdTerm = state.terminals[state.terminals.length - 1];
  const beforeLen = cmdTerm.sent.length;
  state.commands.get('ros2OneClick.terminateCommand')(cmdItem);
  await sleep(100);
  console.log('    发送的内容:', JSON.stringify(cmdTerm.sent.slice(beforeLen)));
  console.log('    是 ETX(\\x03):', cmdTerm.sent.slice(beforeLen).every((s) => s === '\u0003'));

  console.log('\n== 5. 日志 ==');
  state.outputChannel.lines
    .filter((l) => /停止|SIGINT|symlink|Ctrl\+C/.test(l))
    .forEach((l) => console.log('   ', l));

  ext.deactivate();

  if (backup !== null) {
    fs.writeFileSync(CMD_FILE, backup);
  } else if (fs.existsSync(CMD_FILE)) {
    fs.unlinkSync(CMD_FILE);
  }
  console.log('\n[完成]');
})().catch((err) => {
  console.error('测试失败:', err);
  process.exit(1);
});
