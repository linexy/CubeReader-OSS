# CubeReader OSS Android

Android 8.0（API 26）及以上。书架、文件导入、阅读、笔记和统计均在本机运行。离线听书需要系统语音引擎及已下载的语音包。选词查询会交给支持文本处理的已安装应用。

## 构建

安装 Node.js 22.12+、pnpm 11、JDK 17 和 Android SDK 35。将 `ANDROID_HOME` 指向 SDK，或在本机 `apps/android/local.properties` 中设置 `sdk.dir`。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
cd apps/android
./gradlew testDebugUnitTest assembleDebug
```

Gradle 会调用 pnpm 构建内嵌阅读器。APK 在 `app/build/outputs/apk/debug/app-debug.apk`，可用 `adb install -r app/build/outputs/apk/debug/app-debug.apk` 安装。调试签名供本机测试，正式发布可配置独立签名。

可选进度同步的使用方式见[项目首页](../../README.md#跨设备续读)。
