# Windows 安装版应用内更新

NSIS 安装版启动后检查 `https://banju.example.com/download/windows/latest.yml`。用户点击「下载更新」后才下载，完成后可以选「重启更新」。Windows 便携版和 macOS 继续沿用原有更新入口。

## 发版

1. 先让 Pages 部署带 `/download/windows/` 路由的边缘代理。
2. Windows 发布的标签与 `desktop/package.json` 和锁文件版本保持一致。仅发 Windows 时，保留上一个全平台发布的 GitHub Latest 标记。Windows 更新清单从拥有对应安装包和清单的正式发布中读取。
3. 在公开仓库 `shisiyu-cmd/banju-releases` 的同一个正式发布里上传 NSIS 安装包、对应的 `.exe.blockmap` 和 `latest.yml`。如已设置 GitHub Actions Secret `BANJU_RELEASES_TOKEN`，桌面发布工作流会同时上传到公开仓库。手动发版使用同一次构建的三项产物。
4. 用一台已装旧版更新器的 Windows 机器验证检查、下载进度和重启，并确认本地记录仍可用。首次迁移的用户需手动安装带更新器的版本。

校验下载完整性使用 `electron-updater` 和构建生成的 SHA-512。Windows 安装包当前沿用项目现有签名配置。

## 双版本回归

Windows 安装包构建后，运行 `node desktop/test-fixtures/update-e2e.cjs`。测试仅在临时目录创建独立的 0.0.1 和 0.0.2 安装包，使用本机回环地址提供更新，不创建快捷方式。它会检查普通退出保留旧版、用户确认后覆盖原目录、新版自动启动和读取测试数据。发布工作流要求自动启动通过。

受限测试环境可以单独设置 `BANJU_ISOLATED_RUNNER=1` 排查安装路径。该模式只给测试应用传启动参数，若安装器未拉起程序，测试会主动启动新版并单独报告。这个结果只能证明安装和数据保留。正式发布检查不设置此项。
