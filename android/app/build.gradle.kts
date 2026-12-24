// Sky Cordon - Android application module: a thin WebView shell around the web
// build. Kotlin is compiled by AGP's built-in Kotlin support, so no Kotlin
// plugin is applied here (see ../build.gradle.kts).

plugins {
    alias(libs.plugins.android.application)
}

android {
    namespace = "com.skycordon.game"

    // SDK levels come from ../gradle/libs.versions.toml; setup-sdk.sh installs
    // the matching platform package ("platforms;android-<major>.<minor>").
    compileSdk {
        version = release(libs.versions.compileSdk.get().toInt()) {
            minorApiLevel = libs.versions.compileSdkMinor.get().toInt()
        }
    }

    defaultConfig {
        applicationId = "com.skycordon.game"
        minSdk = libs.versions.minSdk.get().toInt()
        targetSdk = libs.versions.targetSdk.get().toInt()
        versionCode = 4
        versionName = "0.4.0"
    }

    signingConfigs {
        // The same throwaway key on every computer, so that a new debug APK
        // installs over the last one. Its password is public: never sign a
        // store release with it.
        getByName("debug") {
            storeFile = rootDir.resolve("keys/debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
    }

    buildTypes {
        release {
            // Minification stays off for now: the app code is one small activity
            // and the payload is web assets, which R8 does not touch.
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            // SIGNING: no signingConfig is set, so "assembleRelease" produces
            // app-release-unsigned.apk and "bundleRelease" an unsigned bundle.
            // Neither can be installed or uploaded until it is signed with your
            // own key. README.md ("Sign a release") shows how to sign the APK
            // with apksigner. Never put keystore passwords in this file.
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    androidResources {
        // Already-compressed web assets are stored (not deflated) in the APK so
        // the WebView can stream them straight out of the archive.
        noCompress.addAll(listOf("jpg", "jpeg", "png", "webp", "glb", "wasm", "woff2"))

        // Package the web build exactly as it is. The default pattern also
        // drops every file whose name starts with "." and every directory whose
        // name starts with "_", which silently breaks web builds that use such
        // names. This keeps only the version-control and editor exclusions.
        ignoreAssetsPattern = "!.svn:!.git:!.ds_store:!*.scc:!CVS:!thumbs.db:!picasa.ini:!*~"
    }
}

dependencies {
    implementation(libs.androidx.activity)
    implementation(libs.androidx.core)
    implementation(libs.androidx.webkit)
}

// ---- web build -> APK assets (begin) ----------------------------------------
// The web app is built by the parent project into ../dist (android/../dist).
// syncWebDist mirrors that directory into src/main/assets/www, which the
// WebView serves as https://appassets.androidplatform.net/assets/www/.
// The copy is git-ignored and is refreshed before every build.
//
// Use another directory with:  ./gradlew -PskyCordon.webDist=/path/to/dist ...

// A relative path is resolved against the android/ directory.
val webDistDir: File =
    rootDir.resolve(providers.gradleProperty("skyCordon.webDist").orNull ?: "../dist").normalize()
val webDistIndex: File = webDistDir.resolve("index.html")
val webAssetsDir: File = layout.projectDirectory.dir("src/main/assets/www").asFile

val checkWebDist = tasks.register("checkWebDist") {
    group = "build"
    description = "Fails with a clear message when the web build (index.html) is missing."
    val indexFile = webDistIndex
    val distDir = webDistDir
    doLast {
        if (!indexFile.isFile) {
            throw GradleException(
                "Web build not found: $indexFile does not exist.\n" +
                    "Build the web app first: run \"npm ci && npm run build\" in ${distDir.parentFile}, " +
                    "or run android/build-apk.sh, which does both steps.\n" +
                    "To package a different directory pass -PskyCordon.webDist=<dir containing index.html>."
            )
        }
    }
}

val syncWebDist = tasks.register<Sync>("syncWebDist") {
    group = "build"
    description = "Mirrors the web build (../dist) into src/main/assets/www."
    dependsOn(checkWebDist)
    from(webDistDir)
    into(webAssetsDir)
}

// preBuild is the first task of every variant, so the copy always happens
// before the assets are merged (merge<Variant>Assets) and before lint reads them.
tasks.named("preBuild") {
    dependsOn(syncWebDist)
}
// ---- web build -> APK assets (end) ------------------------------------------
