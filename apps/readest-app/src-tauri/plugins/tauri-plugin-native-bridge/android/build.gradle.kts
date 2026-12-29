plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.readest.native_bridge"
    compileSdk = 36

    defaultConfig {
        minSdk = 23 // androidx.window needs it; the app itself is at 26.
        targetSdk = 36 // Keep the instrumented test APK aligned with the app.

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        consumerProguardFiles("consumer-rules.pro")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }

    flavorDimensions += "store"
    flavorDimensions += "pen"
    productFlavors {
        create("foss") {
            dimension = "store"
        }
        create("googleplay") {
            dimension = "store"
        }
        // Handwriting (issue #3673): BOOX raw drawing needs the Onyx Pen SDK,
        // which only BOOX's own Maven host serves. It is opt-in
        // (-PpenFlavor=booxPen); see android/README-pen.md.
        create("genericPen") {
            dimension = "pen"
        }
        create("booxPen") {
            dimension = "pen"
            consumerProguardFiles("proguard-boox.pro")
        }
    }
}

// Default builds never declare (or contact) the BOOX repository. The app
// module declares it too, as consumers resolve with their own repositories.
if (findProperty("penFlavor") == "booxPen") {
    repositories {
        maven { url = uri("https://repo.boox.com/repository/maven-public/") }
    }
}

dependencies {
    "booxPenImplementation"("com.onyx.android.sdk:onyxsdk-pen:1.4.11") {
        // An old transitive dependency (easypermissions) drags in the pre-AndroidX
        // support library, which clashes with androidx.core.
        exclude(group = "com.android.support")
    }
    // The Pen SDK reflects into BOOX's framework classes, which Android hides
    // from apps that target a recent SDK (see BooxPenInputController).
    "booxPenImplementation"("org.lsposed.hiddenapibypass:hiddenapibypass:6.1")
    "googleplayImplementation"("com.android.billingclient:billing:9.1.0")
    "googleplayImplementation"("com.google.android.gms:play-services-base:18.5.0")
    "googleplayImplementation"("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.6.4")
    implementation("androidx.core:core-ktx:1.12.0")
    implementation("androidx.appcompat:appcompat:1.6.1")
    implementation("androidx.browser:browser:1.8.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.google.android.material:material:1.7.0")
    // EncryptedSharedPreferences (sync passphrase keychain backing).
    // Stays on the 1.1.0-alpha line because the stable 1.0.x release
    // doesn't support modern API targets cleanly; alpha is widely used
    // in production and the API is stable.
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    implementation("androidx.media:media:1.7.1")
    // Galaxy Z Fold cover screen: WindowAreaController (rear display presentation).
    implementation("androidx.window:window:1.5.1")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.5")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.1")
    implementation(project(":tauri-android"))
}
