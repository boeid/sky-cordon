# Sky Cordon - R8 / ProGuard rules for the app module.
#
# Placeholder: code shrinking is switched off (isMinifyEnabled = false in
# build.gradle.kts), so nothing in this file is applied yet. The file must
# exist because the release build type references it and AGP 9 fails the build
# when a referenced rules file is missing.
#
# Nothing needs to be kept by hand at the moment:
# - MainActivity is referenced from AndroidManifest.xml, which R8 honours.
# - androidx.webkit, androidx.activity and androidx.core ship their own
#   consumer rules.
# - There is no addJavascriptInterface bridge. If one is ever added, its
#   @JavascriptInterface methods must be kept:
#
#   -keepclassmembers class com.skycordon.game.** {
#       @android.webkit.JavascriptInterface <methods>;
#   }
