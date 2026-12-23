// Sky Cordon - Android wrapper (standalone Gradle build).
//
// This build only packages the web app from ../dist into an APK and shows it in
// a WebView. All versions live in gradle/libs.versions.toml.

pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "sky-cordon-android"
include(":app")

// Self-diagnosis only (never fails the build): the Android Gradle plugin stops
// with "SDK location not found" when no SDK is configured, so say up front how
// to fix that.
val sdkDirConfigured = rootDir.resolve("local.properties").let { file ->
    file.isFile && file.readLines().any { it.trim().startsWith("sdk.dir") }
}
val sdkEnvConfigured = sequenceOf("ANDROID_HOME", "ANDROID_SDK_ROOT")
    .any { name -> !providers.environmentVariable(name).orNull.isNullOrBlank() }
if (!sdkDirConfigured && !sdkEnvConfigured) {
    logger.warn(
        "sky-cordon: no Android SDK is configured (no sdk.dir in ${rootDir.resolve("local.properties")} " +
            "and neither ANDROID_HOME nor ANDROID_SDK_ROOT is set). Run ./setup-sdk.sh first."
    )
}
