import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.compiler)
}

// Release signing data stays outside the repository. Create the file at
// ~/.drdoom-keys/signing.properties (storeFile, storePassword, keyAlias,
// keyPassword) or point DRDOOM_SIGNING_PROPERTIES at it.
// See docs/APK_RELEASE.md.
val signingPropsFile: File? = run {
    val custom = System.getenv("DRDOOM_SIGNING_PROPERTIES")
    val file = if (!custom.isNullOrBlank()) File(custom) else File(System.getProperty("user.home"), ".drdoom-keys/signing.properties")
    if (file.isFile) file else null
}
val signingProps = Properties().apply {
    signingPropsFile?.inputStream()?.use { load(it) }
}

android {
    namespace = "com.drdoom.mobile"
    compileSdk {
        version = release(36) {
            minorApiLevel = 1
        }
    }

    defaultConfig {
        applicationId = "com.drdoom.mobile"
        minSdk = 26
        targetSdk = 36
        versionCode = 3
        versionName = "1.2.0"
    }

    signingConfigs {
        if (signingPropsFile != null) {
            create("release") {
                storeFile = File(signingProps.getProperty("storeFile"))
                storePassword = signingProps.getProperty("storePassword")
                keyAlias = signingProps.getProperty("keyAlias")
                keyPassword = signingProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            if (signingPropsFile != null) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    buildFeatures {
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.okhttp)
    implementation("com.github.k2-fsa.sherpa-onnx:sherpa-onnx:v1.13.5")
    implementation("com.google.zxing:core:3.5.3")
    implementation(libs.kotlinx.coroutines.android)
    debugImplementation(libs.androidx.compose.ui.tooling)
}


// The wake-word model is a generated Android asset. Prepare it before any
// variant merges assets, so the APK can never silently ship without Victor KWS.
val drDoomRepoRoot = rootProject.projectDir.parentFile
val prepareVictorWakeAssets = tasks.register<Exec>("prepareVictorWakeAssets") {
    group = "dr doom"
    description = "Download and prepare the local Victor wake-word model for Android."
    workingDir(drDoomRepoRoot)
    commandLine("node", File(drDoomRepoRoot, "scripts/prepare-android-kws-model.cjs").absolutePath)
}
tasks.named("preBuild").configure {
    dependsOn(prepareVictorWakeAssets)
}
