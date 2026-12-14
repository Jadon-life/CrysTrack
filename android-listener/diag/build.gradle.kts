plugins {
    id("com.android.application")
}

android {
    namespace = "com.crystrack.listenerdiag"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.crystrack.listenerdiag"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "1.1"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // CI diagnostic: debug signing is fine; it only proves a
            // Gradle-built APK installs on the tablet.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
