plugins { alias(libs.plugins.android.library) }

dependencies {
    api(project(":core:model"))
    implementation(project(":core:network"))
    implementation(libs.jsoup)
    implementation(libs.coroutines)
}

tasks.withType<Test>().configureEach {
    systemProperty("jhs.repository", rootProject.rootDir.resolve("../..").canonicalPath)
}
