plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.sunpath.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.sunpath.tv"
        minSdk = 23
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }

    // The web app (index.html, styles.css, script.js, assets/) lives one folder up.
    // It is copied into the APK at build time, so there is only one copy to edit.
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/webAssets"))
}

val copyWebApp by tasks.registering(Sync::class) {
    from(rootProject.projectDir.parentFile) {
        include("index.html", "styles.css", "script.js", "assets/**")
    }
    into(layout.buildDirectory.dir("generated/webAssets/web"))
}
tasks.named("preBuild") { dependsOn(copyWebApp) }

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
}
