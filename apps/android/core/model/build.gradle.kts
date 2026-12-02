plugins { alias(libs.plugins.android.library) }

dependencies {
    api(libs.serialization.json)
    implementation(platform(libs.compose.bom))
    implementation("androidx.compose.runtime:runtime-annotation")
}
