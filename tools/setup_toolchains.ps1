# -*- coding: utf-8 -*-
"""一键装好 Android / 桌面构建工具链（全部用户级，不需要管理员）。

为什么是脚本而不是文档
----------------------
这些工具都要手动解压、配环境变量、接受 SDK 许可。写成文档，下次换机器还得
照着做一遍，还容易漏掉某一步（比如 licenses 没接受，Gradle 会在最后一步报错）。

已装好之后**不要重复跑**：每一步都会先检查目录。

装的是
------
    JDK 17          Microsoft OpenJDK（zip，解压即用）
    Android SDK     命令行工具 + platform-tools + android-34 + build-tools 34.0.0
    Gradle 8.2.1    Android 构建用（Capacitor 6 的 AGP 8.2 配套）
    Rust            rustup 用户级安装（桌面 Tauri 用）

用法
----
    powershell -ExecutionPolicy Bypass -File tools\\setup_toolchains.ps1
    powershell -ExecutionPolicy Bypass -File tools\\setup_toolchains.ps1 -SkipRust

之后构建：

    cd app && npm install && npx cap sync android
    cd android && gradlew assembleDebug        # 需要 ASCII 路径，见文档
    cd desktop && npx tauri build
"""

param(
  [string]$Root = "D:\dev",
  [switch]$SkipRust,
  [switch]$SkipAndroid
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Say($m) { Write-Host "==> $m" -ForegroundColor Cyan }
function Have($p) { Test-Path $p }

New-Item -ItemType Directory -Force -Path "$Root\_downloads" | Out-Null

# ---------------------------------------------------------------- JDK
$jdkDir = Get-ChildItem "$Root\jdk" -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $jdkDir) {
  Say "下载 JDK 17（Microsoft OpenJDK）"
  $url = "https://aka.ms/download-jdk/microsoft-jdk-17.0.13-windows-x64.zip"
  Invoke-WebRequest $url -OutFile "$Root\_downloads\jdk17.zip" -UseBasicParsing -TimeoutSec 1800
  Expand-Archive "$Root\_downloads\jdk17.zip" -DestinationPath "$Root\jdk" -Force
  $jdkDir = Get-ChildItem "$Root\jdk" -Directory | Select-Object -First 1
}
$JAVA_HOME = $jdkDir.FullName
Say "JAVA_HOME = $JAVA_HOME"

# ---------------------------------------------------------------- Android
if (-not $SkipAndroid) {
  $sdk = "$Root\android-sdk"
  if (-not (Have "$sdk\cmdline-tools\latest\bin\sdkmanager.bat")) {
    Say "下载 Android 命令行工具"
    Invoke-WebRequest "https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip" `
      -OutFile "$Root\_downloads\cmdline-tools.zip" -UseBasicParsing -TimeoutSec 1800
    New-Item -ItemType Directory -Force -Path "$sdk\cmdline-tools" | Out-Null
    Expand-Archive "$Root\_downloads\cmdline-tools.zip" -DestinationPath "$sdk\cmdline-tools" -Force
    # sdkmanager 期望 cmdline-tools\latest 这一层
    $inner = "$sdk\cmdline-tools\cmdline-tools"
    if (Have $inner) { Move-Item $inner "$sdk\cmdline-tools\latest" -Force }
  }

  $env:JAVA_HOME = $JAVA_HOME
  $env:ANDROID_HOME = $sdk
  $env:ANDROID_SDK_ROOT = $sdk
  $env:Path = "$JAVA_HOME\bin;$sdk\cmdline-tools\latest\bin;$env:Path"

  Say "安装 platform-tools / android-34 / build-tools 34.0.0"
  $yes = ("y`n" * 60)
  $yes | & "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root=$sdk `
    "platform-tools" "platforms;android-34" "build-tools;34.0.0" | Out-Null
  $yes | & "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root=$sdk --licenses | Out-Null
  Say "Android SDK 就绪：$sdk"
}

# ---------------------------------------------------------------- Gradle
if (-not (Have "$Root\gradle\gradle-8.2.1\bin\gradle.bat")) {
  Say "下载 Gradle 8.2.1（腾讯云镜像，官方源在国内不稳定）"
  $ok = $false
  foreach ($u in @(
      "https://mirrors.cloud.tencent.com/gradle/gradle-8.2.1-bin.zip",
      "https://services.gradle.org/distributions/gradle-8.2.1-bin.zip")) {
    try {
      Invoke-WebRequest $u -OutFile "$Root\_downloads\gradle.zip" -UseBasicParsing -TimeoutSec 1800
      if ((Get-Item "$Root\_downloads\gradle.zip").Length -gt 50MB) { $ok = $true; break }
    } catch { Write-Host "    $u 失败，换下一个" }
  }
  if (-not $ok) { throw "Gradle 下载失败（所有镜像）" }
  Expand-Archive "$Root\_downloads\gradle.zip" -DestinationPath "$Root\gradle" -Force
}
Say "Gradle 就绪：$Root\gradle\gradle-8.2.1"

# ---------------------------------------------------------------- Rust
if (-not $SkipRust) {
  if (-not (Have "$env:USERPROFILE\.cargo\bin\rustc.exe")) {
    Say "安装 Rust（用户级）"
    Invoke-WebRequest "https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe" `
      -OutFile "$Root\_downloads\rustup-init.exe" -UseBasicParsing -TimeoutSec 600
    $env:CARGO_HOME = "$env:USERPROFILE\.cargo"
    $env:RUSTUP_HOME = "$env:USERPROFILE\.rustup"
    & "$Root\_downloads\rustup-init.exe" -y --no-modify-path --profile minimal | Out-Null
  }
  $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
  Say ("Rust 就绪：" + (& rustc --version))
  # Rust 在 Windows 上用 MSVC 链接器；没有 Visual Studio 的话这里会失败
  $vs = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  if (Have $vs) {
    Say ("MSVC 链接器可用：" + (& $vs -latest -property installationPath))
  } else {
    Write-Host "    警告：没找到 Visual Studio，Rust 能编译但链接会失败" -ForegroundColor Yellow
  }
}

# ---------------------------------------------------------------- 输出环境变量
Write-Host ""
Say "写一份环境变量脚本：$Root\env.ps1"
@"
# 由 tools/setup_toolchains.ps1 生成
`$env:JAVA_HOME = "$JAVA_HOME"
`$env:ANDROID_HOME = "$Root\android-sdk"
`$env:ANDROID_SDK_ROOT = "$Root\android-sdk"
`$env:GRADLE_USER_HOME = "$Root\gradle-home"
`$env:Path = "$JAVA_HOME\bin;$Root\android-sdk\platform-tools;$Root\android-sdk\cmdline-tools\latest\bin;$Root\gradle\gradle-8.2.1\bin;$env:USERPROFILE\.cargo\bin;" + `$env:Path
"@ | Set-Content "$Root\env.ps1" -Encoding utf8

Write-Host ""
Write-Host "完成。新开的终端里先跑：" -ForegroundColor Green
Write-Host "    . $Root\env.ps1"
