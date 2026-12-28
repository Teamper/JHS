plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose)
    alias(libs.plugins.serialization)
}

val upgrade = providers.gradleProperty("jhsV28Upgrade").map { it.toBoolean() }.getOrElse(false)
val signingKeys = listOf("JHS_V28_KEYSTORE", "JHS_V28_STORE_PASSWORD", "JHS_V28_KEY_ALIAS", "JHS_V28_KEY_PASSWORD")
val v28Signing = signingKeys.associateWith { providers.environmentVariable(it).orNull }
if (upgrade) {
    require(v28Signing.values.none { it.isNullOrBlank() }) { "The V28 upgrade build requires the original signing configuration." }
}

android {
    namespace = "io.github.teamper.jhs.android"
    compileSdk = 37

    defaultConfig {
        applicationId = if (upgrade) "io.github.teamper.jhs.dev" else "io.github.teamper.jhs.dev.native.lab"
        minSdk = 29
        targetSdk = 36
        versionCode = 30
        versionName = "1.0.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("boolean", "V28_UPGRADE", upgrade.toString())
    }

    signingConfigs {
        getByName("debug") {
            storeFile = file("debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
        if (upgrade) {
            create("v28") {
                storeFile = file(v28Signing.getValue("JHS_V28_KEYSTORE")!!)
                storePassword = v28Signing.getValue("JHS_V28_STORE_PASSWORD")
                keyAlias = v28Signing.getValue("JHS_V28_KEY_ALIAS")
                keyPassword = v28Signing.getValue("JHS_V28_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // The optimized lab build installs over the debug build and keeps its data.
            signingConfig = signingConfigs.getByName(if (upgrade) "v28" else "debug")
        }
    }

    buildFeatures {
        buildConfig = true
        compose = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

androidComponents {
    beforeVariants(selector().withBuildType("debug")) { it.enable = !upgrade }
}

dependencies {
    implementation(project(":design-system"))
    implementation(project(":core:model"))
    implementation(project(":core:database"))
    implementation(project(":core:network"))
    implementation(project(":core:crypto"))
    implementation(project(":core:parsers"))
    implementation(project(":core:sync"))
    implementation(project(":core:cloud"))
    implementation(project(":core:data"))
    implementation(project(":feature:common"))
    implementation(project(":feature:discover"))
    implementation(project(":feature:follow"))
    implementation(project(":feature:library"))
    implementation(project(":feature:detail"))
    implementation(project(":feature:mine"))
    implementation(libs.activity.compose)
    implementation(libs.core.splashscreen)
    implementation(libs.lifecycle.runtime)
    implementation(libs.lifecycle.viewmodel)
    implementation(libs.lifecycle.compose.viewmodel)
    implementation(libs.navigation.compose)
    implementation(libs.coroutines)
    implementation(libs.work.runtime)
    implementation(libs.coil.network)
    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test)
    androidTestImplementation(libs.android.test.junit)
    androidTestImplementation(libs.android.test.runner)
    androidTestImplementation(libs.android.test.espresso)
    androidTestImplementation(libs.okhttp.mock)
    androidTestImplementation(libs.okhttp.tls)
    androidTestImplementation(libs.webkit)
    debugImplementation(libs.compose.ui.test.manifest)
}
