// The Neddy bridge app: links a Neddy watch to Neddy through this phone's internet (docs/WATCH-BLUETOOTH-PLAN.md).
pluginManagement {
    repositories {
        google()
        // Google's mirror of Maven Central first: Maven Central itself turns busy build machines away (429).
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        // Google's mirror of Maven Central first: Maven Central itself turns busy build machines away (429).
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
    }
}
rootProject.name = "neddy-bridge"
include(":app")
