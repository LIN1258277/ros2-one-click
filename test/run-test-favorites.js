/* 验证：命令停止后绿灯熄灭 + 收藏置顶 */
const Module = require('module');
const fs = require('fs');
const path = require('path');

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

function iconOf(view, node) {
  return view.provider.getTreeItem(node).iconPath.id;
}
function labelOf(view, node) {
  return view.provider.getTreeItem(node).label;
}

(async () => {
  if (fs.existsSync(CMD_FILE)) fs.unlinkSync(CMD_FILE);
  delete store['__state_ros2OneClick.favorites'];

  ext.activate(ctx);
  const pkgView = state.treeViews['ros2OneClick.packages'];
  const launchView = state.treeViews['ros2OneClick.launches'];
  const cmdView = state.treeViews['ros2OneClick.commands'];

  console.log('== A. 准备一条命令 ==');
  state.inputBoxQueue.push('ros2 run teleop_twist_keyboard teleop_twist_keyboard', '键盘控制');
  await state.commands.get('ros2OneClick.addCommand')();
  const cmdItem = cmdView.provider.getChildren()[0];
  console.log('   命令:', cmdItem.name);

  console.log('\n== B. 执行后是绿灯 ==');
  await state.commands.get('ros2OneClick.runCommand')(cmdItem);
  console.log('   图标:', iconOf(cmdView, cmdItem), '| contextValue:', cmdView.provider.getTreeItem(cmdItem).contextValue);

  console.log('\n== C. 发 Ctrl+C 后绿灯要灭 ==');
  state.commands.get('ros2OneClick.terminateCommand')(cmdItem);
  console.log('   刚发完:', iconOf(cmdView, cmdItem));
  await sleep(1200);
  console.log('   1.2 秒后:', iconOf(cmdView, cmdItem));
  console.log('   contextValue:', cmdView.provider.getTreeItem(cmdItem).contextValue);
  console.log('   isRunning:', cmdView.provider.isRunning(cmdItem.id));

  console.log('\n== D. shell integration 更快熄灭 ==');
  await state.commands.get('ros2OneClick.runCommand')(cmdItem); // 终端已存在且已停 → 直接重跑
  console.log('   重跑后:', iconOf(cmdView, cmdItem));
  const term = state.terminals[state.terminals.length - 1];
  console.log('   终端数（应仍为 1）:', state.terminals.length);
  state.shellExecutionHandlers.forEach((h) => h({ terminal: term, exitCode: 0 }));
  console.log('   收到结束事件后:', iconOf(cmdView, cmdItem));

  console.log('\n== E. 收藏置顶：软件包 ==');
  const pkgs = pkgView.provider.getChildren();
  const targetPkg = pkgs.find((p) => p.name === 'learning_topic');
  console.log('   收藏前前 3 个:', pkgs.slice(0, 3).map((p) => p.name).join(', '));
  state.commands.get('ros2OneClick.toggleFavorite')(targetPkg);
  const afterPkg = pkgView.provider.getChildren();
  console.log('   收藏后前 3 个:', afterPkg.slice(0, 3).map((p) => p.name).join(', '));
  console.log('   置顶项 label:', labelOf(pkgView, afterPkg[0]));
  console.log('   是否在首位:', afterPkg[0].name === 'learning_topic');

  console.log('\n== F. 收藏置顶：启动文件 ==');
  const launches = launchView.provider.getChildren();
  const targetLaunch = launches.find((l) => l.name === 'display.launch.py');
  console.log('   收藏前第一个:', launches[0].name);
  state.commands.get('ros2OneClick.toggleFavorite')(targetLaunch);
  const afterLaunch = launchView.provider.getChildren();
  console.log('   收藏后第一个:', afterLaunch[0].name, '| label:', labelOf(launchView, afterLaunch[0]));

  console.log('\n== G. 收藏置顶：常用命令 ==');
  state.inputBoxQueue.push('ros2 topic list -t', '列出话题');
  await state.commands.get('ros2OneClick.addCommand')();
  const cmds = cmdView.provider.getChildren();
  const second = cmds[1];
  console.log('   收藏前顺序:', cmds.map((c) => c.name).join(' | '));
  state.commands.get('ros2OneClick.toggleFavorite')(second);
  const afterCmd = cmdView.provider.getChildren();
  console.log('   收藏后顺序:', afterCmd.map((c) => c.name).join(' | '));
  console.log('   置顶项 label:', labelOf(cmdView, afterCmd[0]));

  console.log('\n== H. 再点一次取消收藏 ==');
  state.commands.get('ros2OneClick.toggleFavorite')(targetPkg);
  const restored = pkgView.provider.getChildren();
  console.log('   恢复后前 3 个:', restored.slice(0, 3).map((p) => p.name).join(', '));
  console.log('   首位是否还是 learning_topic:', restored[0].name === 'learning_topic');

  console.log('\n== I. 收藏持久化 ==');
  console.log('   workspaceState 内容:', JSON.stringify(store['__state_ros2OneClick.favorites']));

  console.log('\n== J. 日志 ==');
  state.outputChannel.lines.filter((l) => /收藏|已停止|执行结束/.test(l)).forEach((l) => console.log('   ', l));

  ext.deactivate();
  if (backup !== null) fs.writeFileSync(CMD_FILE, backup);
  else if (fs.existsSync(CMD_FILE)) fs.unlinkSync(CMD_FILE);
  delete store['__state_ros2OneClick.favorites'];
  console.log('\n[完成]');
})().catch((err) => {
  console.error('测试失败:', err);
  process.exit(1);
});
