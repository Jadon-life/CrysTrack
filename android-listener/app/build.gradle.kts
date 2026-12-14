plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.crystrack.listener"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.crystrack.listener"
        // 26 = Android 8.0. Covers virtually every phone in use, and gives us
        // notification channels + JobScheduler without AndroidX.
        minSdk = 26
        targetSdk = 34
        versionCode = 3
        versionName = "0.2.0"
    }

    buildTypes {
        release {
            // Sideload build: no Play Store, no paid signing. A debug-signed
            // APK installs fine; see README for the optional free keystore.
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
}

dependencies {
    // Deliberately NO AndroidX / WorkManager / Compose: framework APIs only
    // (NotificationListenerService, JobScheduler, SharedPreferences).
    // Smaller APK, faster build, fewer moving parts, ₦0.
    testImplementation("junit:junit:4.13.2")
}
