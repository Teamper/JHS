plugins { alias(libs.plugins.android.library) }

dependencies {
    api(project(":core:database"))
    implementation(project(":core:crypto"))
    implementation(project(":core:network"))
    implementation(libs.coroutines)
}

tasks.withType<Test>().configureEach {
    maxHeapSize = "256m"
    systemProperty("jhs.repository", rootProject.rootDir.resolve("../..").canonicalPath)
}
