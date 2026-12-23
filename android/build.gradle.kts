// Top-level build file of the Sky Cordon Android wrapper.

buildscript {
    dependencies {
        // AGP 9 compiles Kotlin itself ("built-in Kotlin"); the
        // org.jetbrains.kotlin.android plugin must NOT be applied. AGP 9.0-9.5
        // bundles Kotlin Gradle plugin 2.2.10; this is the documented way to use
        // a newer one (https://developer.android.com/build/migrate-to-built-in-kotlin).
        // The Kotlin standard library that goes into the APK follows this version.
        classpath(libs.kotlin.gradle.plugin)
    }
}

plugins {
    alias(libs.plugins.android.application) apply false
}
