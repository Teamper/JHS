plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.compose)
}

android { buildFeatures.compose = true }

dependencies {
    implementation(project(":feature:common"))
    implementation(project(":core:cloud"))
    implementation(libs.lifecycle.runtime)
    implementation(project(":design-system"))
    implementation(project(":core:model"))
    implementation(libs.coroutines)
    implementation(project(":core:network"))
    implementation(libs.activity.compose)
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.hls)
    implementation(libs.media3.ui)
    implementation(libs.media3.datasource)
    implementation(libs.zoomimage)
    testImplementation(libs.kotlinx.coroutines.test)
}
