plugins { alias(libs.plugins.android.library) }

dependencies {
    api(project(":core:model"))
    api(project(":core:parsers"))
    implementation(project(":core:database"))
    implementation(project(":core:crypto"))
    implementation(project(":core:network"))
    implementation(project(":core:sync"))
    implementation(libs.coroutines)
}
