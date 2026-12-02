plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.ksp)
}

ksp { arg("room.schemaLocation", file("schemas").absolutePath) }

dependencies {
    api(project(":core:model"))
    ksp(libs.room.compiler)
    api(libs.room.runtime)
    implementation(libs.sqlite.bundled)
    implementation(libs.coroutines)
}
