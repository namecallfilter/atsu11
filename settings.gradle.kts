pluginManagement {
    repositories {
        mavenCentral()
        gradlePluginPortal()
        maven("https://git.reseam.app/api/packages/reseam/maven") {
            mavenContent { includeGroupAndSubgroups("app.reseam") }
        }
    }
}

plugins {
    id("app.reseam.workspace") version (System.getenv("RESEAM_VERSION") ?: "latest.release")
}

rootProject.name = "atsu-reader"
