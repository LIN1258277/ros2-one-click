# Changelog

All notable changes to the "ROS2 One Click" extension.

## [1.0.0] - 2026-11-28

First public release.

### Added

- **Packages view**: lists every ROS 2 package in the workspace, one click runs `colcon build --packages-select`.
- **Launch view**: lists every `*.launch.py` / `*.launch.xml` / `*.launch.yaml`, one click runs `ros2 launch` in a dedicated terminal.
- **Saved commands view**: store frequently typed commands (e.g. teleop) and run them with one click. Commands live in `.vscode/ros2-commands.json` so they can be edited, backed up and shared.
- Automatic `source` of the ROS distribution and the workspace `install/setup.bash` before every action.
- `--symlink-install` toggle for `colcon build` (on by default), switchable from the packages view title bar.
- Build status icons with relative build time (`5 minutes ago`).
- Launch/command process state shown in the tree, with start, stop and terminate actions.
- Favorites: pin packages, launch files and commands to the top of their list.
- Output channel with the exact command line, working directory, duration and exit code of every operation.
- `--packages-up-to` build mode for rebuilding a package together with its dependencies.
- English UI text, with Simplified Chinese documentation in `README.zh-CN.md`.

### Fixed

- Stopping a launch used to close the terminal, which only sends SIGHUP. `ros2 launch` died without running its shutdown sequence, leaving Gazebo running as an orphan process. Stopping now sends SIGINT so the launch system shuts its own nodes down, escalating to SIGTERM/SIGKILL only if needed.
- The "running" indicator on saved commands stayed green after Ctrl+C. Command state is now tracked explicitly and cleared by shell integration events or a short timeout.
