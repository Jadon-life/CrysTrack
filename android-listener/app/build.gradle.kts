plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.crystrack.listener"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.crystrack.listener"
        // 23 = Android 6.0. Notification channels (API 26+) are guarded in
        // code; older devices use the legacy notification builder.
        minSdk = 26
        targetSdk = 35
        versionCode = 7
        versionName = "0.2.4"
    }

    signingConfigs {
        create("release") {
            // Release keystore lives OUTSIDE the repo; credentials come from
            // the environment only, never from source.
            val ks = System.getenv("CRYSTRACK_KEYSTORE")
            if (ks != null) {
                storeFile = file(ks)
                storePassword = System.getenv("CRYSTRACK_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("CRYSTRACK_KEY_ALIAS") ?: "crystrack"
                keyPassword = System.getenv("CRYSTRACK_KEY_PASSWORD")
            }
            // Maximum install compatibility: JAR (v1) for old Android,
            // APK Signature Schemes v2 + v3 for modern Android.
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
            enableV4Signing = false
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            // CI has no release keystore: debug-sign there, then the APK is
            // re-signed locally with the real release key before delivery.
            signingConfig = if (System.getenv("CRYSTRACK_KEYSTORE") != null) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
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
