# -*- coding: utf-8 -*-
"""给任意 Android 工程接上发布签名与国内镜像。

为什么是脚本而不是改好的文件
----------------------------
Android 工程是 `npx cap add android` 生成的。签名配置和镜像要么提交修改后的
工程（能跑，但每次 Cap 重新生成都会覆盖），要么用脚本在构建前打补丁。

这里选后者：**生成出来的工程保持原样，构建前跑一遍这个脚本**。
好处是 `npx cap add android` 随时可以重来，不会丢配置。

用法
----
    python -X utf8 tools/apply_signing.py --project D:\\dev\\banju\\android
    python -X utf8 tools/apply_signing.py --project app\\android

前置：`app/keystore/banju-release.jks` 存在（tools 里生成过一次就不用再生成）。
"""

from __future__ import annotations

import argparse
import io
import os
import re
import shutil

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
KEYSTORE = os.path.join(ROOT, "app", "keystore", "banju-release.jks")
MIRRORS = """        maven { url 'https://maven.aliyun.com/repository/public' }
        maven { url 'https://maven.aliyun.com/repository/google' }
        maven { url 'https://maven.aliyun.com/repository/gradle-plugin' }
"""


def read_keystore_password() -> str:
    txt = os.path.join(ROOT, "app", "keystore", "keystore.txt")
    if not os.path.exists(txt):
        raise SystemExit("找不到 %s（凭据文件）" % txt)
    body = io.open(txt, encoding="utf-8").read()
    m = re.search(r"密码\s*[:：]\s*(\S+)", body)
    if not m:
        raise SystemExit("keystore.txt 里没有密码行")
    return m.group(1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True, help="Android 工程根目录")
    args = ap.parse_args()
    proj = os.path.abspath(args.project)

    if not os.path.exists(KEYSTORE):
        raise SystemExit("找不到签名证书：%s" % KEYSTORE)

    # 1) 证书与凭据放到工程里（.gitignore 已排除）
    shutil.copyfile(KEYSTORE, os.path.join(proj, "banju-release.jks"))
    pw = read_keystore_password()
    io.open(os.path.join(proj, "keystore.properties"), "w",
            encoding="utf-8", newline="\n").write(
        "storeFile=banju-release.jks\nstorePassword=%s\nkeyAlias=banju\nkeyPassword=%s\n"
        % (pw, pw))
    print("证书与凭据已就位")

    # 2) app/build.gradle：签名配置
    gradle = os.path.join(proj, "app", "build.gradle")
    text = io.open(gradle, encoding="utf-8").read()
    if "keystore.properties" not in text:
        header = (
            "// Release signing. Credentials live in keystore.properties (not in git).\n"
            "def keystoreProps = new Properties()\n"
            "def keystoreFile = rootProject.file('keystore.properties')\n"
            "if (keystoreFile.exists()) {\n"
            "    keystoreProps.load(new FileInputStream(keystoreFile))\n"
            "}\n\n"
        )
        text = header + text
        text = text.replace("android {", """android {
    signingConfigs {
        release {
            if (keystoreFile.exists()) {
                storeFile rootProject.file(keystoreProps['storeFile'])
                storePassword keystoreProps['storePassword']
                keyAlias keystoreProps['keyAlias']
                keyPassword keystoreProps['keyPassword']
            }
        }
    }""", 1)
        text = text.replace("""    buildTypes {
        release {""", """    buildTypes {
        release {
            signingConfig signingConfigs.release""", 1)
        io.open(gradle, "w", encoding="utf-8", newline="\n").write(text)
        print("签名配置已写入 app/build.gradle")
    else:
        print("签名配置已存在，跳过")

    # 3) 根 build.gradle：国内镜像（Maven Central 直连经常握手失败）
    root_gradle = os.path.join(proj, "build.gradle")
    text = io.open(root_gradle, encoding="utf-8").read()
    if "aliyun" not in text:
        text = text.replace("""    repositories {
        google()""", """    repositories {
""" + MIRRORS + """        google()""")
        text = text.replace("""allprojects {
    repositories {
        google()""", """allprojects {
    repositories {
""" + MIRRORS + """        google()""")
        io.open(root_gradle, "w", encoding="utf-8", newline="\n").write(text)
        print("镜像已写入根 build.gradle")
    else:
        print("镜像已存在，跳过")

    # 4) 关掉系统备份：聊天记录不该跟着 Google Drive 跑
    manifest = os.path.join(proj, "app", "src", "main", "AndroidManifest.xml")
    m = io.open(manifest, encoding="utf-8").read()
    if 'android:allowBackup="true"' in m:
        m = m.replace('android:allowBackup="true"', 'android:allowBackup="false"')
        io.open(manifest, "w", encoding="utf-8", newline="\n").write(m)
        print("allowBackup → false")

    print("\n完成。构建：\n  cd %s && gradlew assembleRelease bundleRelease" % proj)


if __name__ == "__main__":
    main()
