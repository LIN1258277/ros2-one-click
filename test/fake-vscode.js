/* 极简的 vscode API 模拟，用来在无 GUI 环境下端到端验证 extension.js */
const path = require('path');
const { exec } = require('child_process');

// 用 ROS2_TEST_WS 指定要测的 ROS 工作空间；不设则假设扩展放在 <ws>/tools/ros2-one-click
const WS = process.env.ROS2_TEST_WS
  ? path.resolve(process.env.ROS2_TEST_WS)
  : path.resolve(__dirname, '../../..');
const store = {};

const state = {
  commands: new Map(),
  terminals: [],
  statusBar: null,
  taskHandlers: [],
  executedCommands: [],
  messages: [],
  quickPickResult: null,
  treeView: null,
  treeViews: {},
  statusMessages: [],
  closeTerminalHandlers: [],
  inputBoxQueue: [],
  warningResult: undefined,
  infoResult: undefined,
  clipboard: '',
  watchers: [],
  activeTextEditor: null,
  shellExecutionHandlers: [],
};

class FakeStatusBarItem {
  constructor() {
    this.text = '';
    this.tooltip = undefined;
    this.command = '';
    this.backgroundColor = undefined;
    this.visible = false;
  }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  dispose() {}
}

class FakeTerminal {
  constructor(opts = {}) {
    this.name = opts.name;
    this.cwd = opts.cwd;
    this.sent = [];
    this.exitStatus = undefined;
    this.disposed = false;
  }
  sendText(text) { this.sent.push(text); }
  show() {}
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.exitStatus = { code: 0 };
    state.closeTerminalHandlers.forEach((h) => h(this));
  }
}

class FakeMarkdownString {
  constructor(value) { this.value = value || ''; }
  appendMarkdown(v) { this.value += v; return this; }
}

class FakeThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
class FakeThemeColor { constructor(id) { this.id = id; } }

class FakeEventEmitter {
  constructor() {
    this.listeners = new Set();
    this.event = (fn) => {
      this.listeners.add(fn);
      return { dispose: () => this.listeners.delete(fn) };
    };
  }
  fire(data) { for (const fn of [...this.listeners]) fn(data); }
  dispose() { this.listeners.clear(); }
}

class FakeTreeItem {
  constructor(label, collapsibleState) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}

class FakeDisposable {
  constructor(fn) { this._fn = fn; }
  dispose() { if (this._fn) this._fn(); }
}

class FakeShellExecution {
  constructor(commandLine, options) {
    this.commandLine = commandLine;
    this.options = options || {};
  }
}

class FakeTask {
  constructor(definition, scope, name, source, execution) {
    this.definition = definition;
    this.scope = scope;
    this.name = name;
    this.source = source;
    this.execution = execution;
    this.presentationOptions = {};
  }
}

class FakeRelativePattern {
  constructor(base, pattern) {
    this.baseUri = base;
    this.pattern = pattern;
  }
}

class FakeWatcher {
  constructor(pattern) {
    this.pattern = pattern;
    this.handlers = { change: [], create: [], delete: [] };
  }
  onDidChange(fn) { this.handlers.change.push(fn); return { dispose() {} }; }
  onDidCreate(fn) { this.handlers.create.push(fn); return { dispose() {} }; }
  onDidDelete(fn) { this.handlers.delete.push(fn); return { dispose() {} }; }
  dispose() {}
  trigger(kind = 'change') { this.handlers[kind].forEach((fn) => fn()); }
}

const disposable = { dispose() {} };
const Uri = {
  file: (p) => ({ fsPath: p, scheme: 'file', path: p, toString: () => `file://${p}` }),
};

const vscode = {
  StatusBarAlignment: { Left: 1, Right: 2 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  TaskScope: { Global: 1, Workspace: 2 },
  TaskRevealKind: { Always: 1, Silent: 2, Never: 3 },
  TaskPanelKind: { Shared: 1, Dedicated: 2, New: 3 },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ThemeIcon: FakeThemeIcon,
  ThemeColor: FakeThemeColor,
  MarkdownString: FakeMarkdownString,
  EventEmitter: FakeEventEmitter,
  TreeItem: FakeTreeItem,
  Disposable: FakeDisposable,
  Task: FakeTask,
  ShellExecution: FakeShellExecution,
  RelativePattern: FakeRelativePattern,
  Uri,
  env: {
    clipboard: {
      writeText(text) { state.clipboard = text; return Promise.resolve(); },
    },
  },

  window: {
    get activeTerminal() {
      return state.terminals.length ? state.terminals[state.terminals.length - 1] : undefined;
    },
    get activeTextEditor() { return state.activeTextEditor; },
    createStatusBarItem() {
      state.statusBar = new FakeStatusBarItem();
      return state.statusBar;
    },
    createTerminal(opts) {
      const t = new FakeTerminal(opts);
      state.terminals.push(t);
      return t;
    },
    createTreeView(id, options) {
      const view = {
        id,
        provider: options.treeDataProvider,
        visible: true,
        message: undefined,
        dispose() {},
      };
      state.treeViews[id] = view;
      state.treeView = view;
      return view;
    },
    createOutputChannel(name) {
      state.outputChannel = {
        name,
        lines: [],
        shown: false,
        appendLine(line) { this.lines.push(line); },
        show() { this.shown = true; },
        dispose() {},
      };
      return state.outputChannel;
    },
    showQuickPick(items) {
      state.quickPickShown = { count: items.length };
      return Promise.resolve(state.quickPickResult);
    },
    showInputBox(options) {
      state.lastInputBox = options;
      if (state.inputBoxQueue.length === 0) return Promise.resolve(undefined);
      return Promise.resolve(state.inputBoxQueue.shift());
    },
    showInformationMessage(msg) {
      state.messages.push(['info', msg]);
      return Promise.resolve(state.infoResult);
    },
    showWarningMessage(msg) {
      state.messages.push(['warn', msg]);
      return Promise.resolve(state.warningResult);
    },
    showErrorMessage(msg) {
      state.messages.push(['error', msg]);
      return Promise.resolve(undefined);
    },
    setStatusBarMessage(msg) {
      state.statusMessages.push(msg);
      return disposable;
    },
    onDidCloseTerminal(handler) {
      state.closeTerminalHandlers.push(handler);
      return { dispose() {} };
    },
    onDidEndTerminalShellExecution(handler) {
      state.shellExecutionHandlers.push(handler);
      return { dispose() {} };
    },
    showTextDocument() { return Promise.resolve(undefined); },
  },

  workspace: {
    workspaceFolders: [{ uri: { fsPath: WS }, name: 'ws', index: 0 }],
    getConfiguration() {
      return {
        get(key, def) {
          const short = key.replace('ros2OneClick.', '');
          return store[short] !== undefined ? store[short] : def;
        },
        update(key, value) {
          store[key.replace('ros2OneClick.', '')] = value;
          return Promise.resolve();
        },
      };
    },
    onDidChangeWorkspaceFolders() { return disposable; },
    onDidChangeConfiguration() { return disposable; },
    createFileSystemWatcher(pattern) {
      const watcher = new FakeWatcher(pattern);
      state.watchers.push(watcher);
      return watcher;
    },
    openTextDocument() { return Promise.resolve({}); },
  },

  commands: {
    registerCommand(name, fn) {
      state.commands.set(name, fn);
      return disposable;
    },
    executeCommand(name, arg) {
      state.executedCommands.push({ name, arg });
      return Promise.resolve(undefined);
    },
  },

  tasks: {
    onDidEndTaskProcess(handler) {
      state.taskHandlers.push(handler);
      return {
        dispose() {
          state.taskHandlers = state.taskHandlers.filter((h) => h !== handler);
        },
      };
    },
    executeTask(task) {
      const cmd = task.execution.commandLine;
      const cwd = task.execution.options.cwd;
      state.executedCommands.push({ name: 'task', arg: { cmd, cwd, label: task.name } });
      if (store.__fakeTaskOnly) {
        setTimeout(() => {
          state.taskHandlers.forEach((h) => h({ execution: { task }, exitCode: 0 }));
        }, 0);
        return Promise.resolve(task);
      }
      return new Promise((resolve) => {
        exec(cmd, { cwd, shell: '/bin/bash', maxBuffer: 1024 * 1024 * 16 }, (err, stdout, stderr) => {
          const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
          state.lastOutput = `${stdout}${stderr}`;
          state.taskHandlers.forEach((h) => h({ execution: { task }, exitCode: code }));
          resolve(task);
        });
      });
    },
  },
};

module.exports = vscode;
module.exports.__state = state;
module.exports.__store = store;
module.exports.__WS = WS;
