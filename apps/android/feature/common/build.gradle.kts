plugins { alias(libs.plugins.android.library) }

dependencies {
    api(project(":core:data"))
    api(libs.lifecycle.viewmodel)
    api(libs.lifecycle.saved.state)
    implementation(libs.coroutines)
}
