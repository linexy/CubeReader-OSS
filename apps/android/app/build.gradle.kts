import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
    id("com.google.devtools.ksp")
}

val keystoreProps = Properties().apply {
    val propsFile = rootProject.file("keystore.properties")
    if (propsFile.exists()) {
        propsFile.inputStream().use { load(it) }
    }
}

fun signingProp(propKey: String, envKey: String): String? =
    keystoreProps.getProperty(propKey)?.takeIf { it.isNotBlank() }
        ?: System.getenv(envKey)?.takeIf { it.isNotBlank() }

val buildReader by tasks.registering(Exec::class) {
    val root = rootProject.projectDir.resolve("../..")
    workingDir(root)
    commandLine("pnpm", "build:android-reader")
    inputs.files(fileTree(root.resolve("apps/web/src")), fileTree(root.resolve("packages/shared/src")),
        fileTree(root.resolve("vendor/foliate-js")), root.resolve("apps/web/android-reader.html"),
        root.resolve("apps/web/vite.android-reader.config.ts"), root.resolve("pnpm-lock.yaml"))
    outputs.dir(project.file("src/main/assets/reader"))
}
tasks.named("preBuild") { dependsOn(buildReader) }

val readerNotices by tasks.registering(Copy::class) {
    from("../../../vendor/foliate-js/LICENSE") { rename { "foliate-js-LICENSE" } }
    from("../../../vendor/foliate-js/vendor") { include("LICENSE.zip.js", "LICENSE.fflate") }
    into(layout.buildDirectory.dir("generated/notices/licenses"))
}
tasks.named("preBuild") { dependsOn(readerNotices) }

android {
    namespace = "com.cubereader.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.cubereader.android.oss"
        minSdk = 26
        targetSdk = 35
        versionCode = 55
        versionName = "0.2.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    sourceSets["main"].assets.srcDir("../../web/public/assets")
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/notices"))

    signingConfigs {
        create("release") {
            val storePath = signingProp("storeFile", "CUBEREADER_KEYSTORE_PATH")
            if (storePath != null) {
                storeFile = rootProject.file(storePath)
                storePassword = signingProp("storePassword", "CUBEREADER_KEYSTORE_PASSWORD")
                keyAlias = signingProp("keyAlias", "CUBEREADER_KEY_ALIAS")
                keyPassword = signingProp("keyPassword", "CUBEREADER_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            val releaseSigning = signingConfigs.getByName("release")
            if (releaseSigning.storeFile != null) {
                signingConfig = releaseSigning
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.10.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.activity:activity-compose:1.9.3")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.navigation:navigation-compose:2.8.4")

    // WebViewAssetLoader for serving foliate-js engine, books, and fonts over HTTPS same-origin
    implementation("androidx.webkit:webkit:1.12.1")

    // Persistence: Room + DataStore
    val roomVersion = "2.6.1"
    implementation("androidx.room:room-runtime:$roomVersion")
    implementation("androidx.room:room-ktx:$roomVersion")
    ksp("androidx.room:room-compiler:$roomVersion")
    implementation("androidx.datastore:datastore-preferences:1.1.1")

    // Network & JSON
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    // Images
    implementation("io.coil-kt:coil-compose:2.7.0")

    // Media3 (ExoPlayer + Foreground MediaSessionService for background MiMo TTS)
    val media3Version = "1.4.1"
    implementation("androidx.media3:media3-exoplayer:$media3Version")
    implementation("androidx.media3:media3-session:$media3Version")
    implementation("androidx.media3:media3-common:$media3Version")

    // Unit testing
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")

    debugImplementation("androidx.compose.ui:ui-tooling")
}
