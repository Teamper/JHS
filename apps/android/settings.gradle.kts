pluginManagement {
    repositories {
        val mirror = providers.environmentVariable("JHS_GOOGLE_MAVEN_MIRROR").orNull
        if (mirror == null) google() else maven(mirror)
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        val mirror = providers.environmentVariable("JHS_GOOGLE_MAVEN_MIRROR").orNull
        if (mirror == null) google() else maven(mirror)
        mavenCentral()
    }
}

rootProject.name = "JHS"
include(":app", ":design-system")
include(":core:model", ":core:database", ":core:network", ":core:crypto", ":core:parsers", ":core:sync", ":core:cloud", ":core:data")
include(":feature:discover", ":feature:follow", ":feature:library", ":feature:detail", ":feature:mine")
include(":feature:common")
