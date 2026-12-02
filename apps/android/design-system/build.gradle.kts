plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.compose)
}

android { buildFeatures.compose = true }

dependencies {
    api(platform(libs.compose.bom))
    api(libs.compose.animation)
    api(libs.compose.ui)
    api(libs.compose.foundation)
    api(libs.compose.material3)
    api(libs.miuix.ui)
    api(libs.miuix.icons)
    api(libs.backdrop)
    api(libs.coil.compose)
    implementation(libs.activity.compose)
    implementation(project(":core:model"))
    implementation(project(":core:network"))
    implementation(libs.coroutines)
}
