plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.serialization)
}

dependencies {
    implementation(libs.serialization.json)
    implementation(project(":core:crypto"))
    api(libs.okhttp)
    api(libs.activity.compose)
    implementation(libs.webkit)
    implementation(libs.coroutines)
}
