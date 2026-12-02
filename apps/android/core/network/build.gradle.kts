plugins { alias(libs.plugins.android.library) }

dependencies {
    api(libs.okhttp)
    api(libs.activity.compose)
    implementation(libs.webkit)
    implementation(libs.coroutines)
}
