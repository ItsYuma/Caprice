# Windows installers

A version tag `v1.2.3` runs the test workflow, then builds two x64 packages and attaches them to that GitHub release. The version on the packages is the tag without the leading `v`. The NSIS setup installs for the current user, under the local app data folder, and does not ask for an administrator. The MSI installs for the machine. A hand-started run of the release workflow uploads the same two files as workflow artifacts. On a tag it also publishes the release. Off a tag it leaves the version in `tauri.conf.json`.

`bun run package:windows` builds those two files on a Windows machine that already has the toolchain. The release job stamps a tag version over the config before that command.

The packages are unsigned. Windows SmartScreen can warn on the first launch.

Set aside: Authenticode signing, an in-app updater, ARM64 and 32-bit builds, and building an installer on every push. Per-machine NSIS was set aside because the config and models already live in the current user's `%LOCALAPPDATA%\caprice`.
