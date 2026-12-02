plugins { alias(libs.plugins.android.library) }

dependencies {
    implementation(project(":core:model"))
    implementation(libs.webkit)
    implementation(libs.coroutines)
}
