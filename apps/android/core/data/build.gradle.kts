plugins { alias(libs.plugins.android.library) }

dependencies {
    api(project(":core:database"))
    api(project(":core:network"))
    api(project(":core:parsers"))
    api(project(":core:sync"))
    implementation(project(":core:crypto"))
    api(libs.datastore.preferences)
    implementation(libs.coroutines)
    testImplementation(libs.kotlinx.coroutines.test)
}
