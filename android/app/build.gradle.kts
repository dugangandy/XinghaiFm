import java.io.File

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

/* 版本号跟桌面端 package.json 走，省得两处对不上 */
val pkgVersion: String = run {
    val f = File(rootProject.projectDir, "../package.json")
    val text = if (f.exists()) f.readText() else ""
    Regex("\"version\"\\s*:\\s*\"([^\"]+)\"").find(text)?.groupValues?.get(1) ?: "1.0.0"
}
val vp = pkgVersion.split(".").map { it.filter(Char::isDigit).toIntOrNull() ?: 0 }
val vCode = vp.getOrElse(0) { 0 } * 10000 + vp.getOrElse(1) { 0 } * 100 + vp.getOrElse(2) { 0 }

android {
    namespace = "com.xinghai.fm"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.xinghai.fm"
        minSdk = 24
        targetSdk = 34
        versionCode = if (vCode > 0) vCode else 1
        versionName = pkgVersion
        /* 产物名在 CI 里统一改，这里不折腾 archivesBaseName */
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = false
            /* 侧载自用：release 也沿用 debug 签名，省一套 keystore */
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    lint {
        abortOnError = false
    }
}

/* 原生视频播放引入 Media3 + OkHttp（Phase 1 起为正式依赖）；音频/WebView 仍走平台 API */
dependencies {
    implementation("androidx.media3:media3-exoplayer:1.4.1")
    /* 广播直播是 HLS（m3u8）：ExoPlayer 需要单独的 HLS 模块才能识别直播流 */
    implementation("androidx.media3:media3-exoplayer-hls:1.4.1")
    implementation("androidx.media3:media3-datasource-okhttp:1.4.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    /* 在线更新：把私有目录里的 APK 交给系统安装器，需要 FileProvider */
    implementation("androidx.core:core:1.13.1")
    /* 纯 JVM 单测（封面缓存键 / mime 判断），不影响 APK 产物 */
    testImplementation("junit:junit:4.13.2")
}
