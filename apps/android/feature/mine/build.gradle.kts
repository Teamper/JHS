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
    implementation(libs.activity.compose)
}
