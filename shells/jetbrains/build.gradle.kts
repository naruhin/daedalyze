import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType
import org.jetbrains.intellij.platform.gradle.TestFrameworkType
import org.jetbrains.intellij.platform.gradle.tasks.PrepareSandboxTask
import org.jetbrains.kotlin.gradle.dsl.JvmDefaultMode
import org.jetbrains.kotlin.gradle.dsl.KotlinVersion

plugins {
    id("org.jetbrains.kotlin.jvm") version "2.3.21"
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "io.github.naruhin"
version = providers.gradleProperty("version").get()

repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}

dependencies {
    intellijPlatform {
        intellijIdea(providers.gradleProperty("platformVersion"))
        bundledPlugin("com.intellij.modules.jcef")
        testBundledPlugin("org.intellij.plugins.markdown")
        testFramework(TestFrameworkType.Platform)
        pluginVerifier()
        zipSigner()
    }
    testImplementation("junit:junit:4.13.2")
}

kotlin {
    jvmToolchain(21)
    compilerOptions {
        // The Kotlin of the oldest supported IDE.
        apiVersion = KotlinVersion.KOTLIN_2_2
        allWarningsAsErrors = true
        // No bridges to the default methods of the platform's interfaces: some of them are experimental.
        jvmDefault = JvmDefaultMode.NO_COMPATIBILITY
    }
}

intellijPlatform {
    buildSearchableOptions = false
    pluginConfiguration {
        version = project.version.toString()
        ideaVersion {
            sinceBuild = providers.gradleProperty("sinceBuild")
            untilBuild = provider { null }
        }
        changeNotes = latestChanges(file("CHANGELOG.md").readText())
    }
    signing {
        certificateChain = providers.environmentVariable("JETBRAINS_CERTIFICATE_CHAIN")
        privateKey = providers.environmentVariable("JETBRAINS_PRIVATE_KEY")
        password = providers.environmentVariable("JETBRAINS_PRIVATE_KEY_PASSWORD")
    }
    publishing {
        token = providers.environmentVariable("JETBRAINS_TOKEN")
    }
    pluginVerification {
        ides {
            create(IntelliJPlatformType.IntellijIdea, providers.gradleProperty("platformVersion"))
            providers.gradleProperty("verifyAlso").orNull?.let { create(IntelliJPlatformType.IntellijIdea, it) }
        }
    }
}

// The analysis server and the web UI: the same files the VS Code extension ships,
// built by `pnpm --filter daedalyze-vscode build`.
val serverBundle = layout.projectDirectory.file("../vscode/dist/daedalyze.mjs")
val uiBundle = layout.projectDirectory.dir("../vscode/media/ui")

val checkBundles = tasks.register("checkBundles") {
    val required = listOf(serverBundle.asFile, uiBundle.file("index.html").asFile)
    doLast {
        required.filterNot { it.isFile }.forEach {
            throw GradleException("$it is missing: run `pnpm --filter daedalyze-vscode build` first")
        }
    }
}

tasks.withType<PrepareSandboxTask>().configureEach {
    dependsOn(checkBundles)
    // Plain files next to lib/: Node.js cannot run a script inside a jar.
    from(serverBundle) { into(pluginName.map { "$it/server" }) }
    from(uiBundle) { into(pluginName.map { "$it/ui" }) }
    from("../../LICENSE") { into(pluginName) }
}

tasks.test {
    dependsOn(checkBundles)
    systemProperty("daedalyze.server", serverBundle.asFile.path)
    systemProperty("daedalyze.fixture", layout.projectDirectory.dir("../../fixtures/basic").asFile.path)
}

/** The newest section of CHANGELOG.md as HTML: a paragraph or a flat list. */
fun latestChanges(markdown: String): String {
    val section = markdown.split(Regex("(?m)^## ")).drop(1).firstOrNull()?.substringAfter('\n')?.trim().orEmpty()
    val escaped = section.replace("&", "&amp;").replace("<", "&lt;").replace(Regex("`([^`]*)`"), "<code>$1</code>")
    return escaped.split(Regex("\n\\s*\n")).joinToString("\n") { block ->
        if (!block.startsWith("- ")) "<p>${block.replace('\n', ' ')}</p>"
        else block.removePrefix("- ").split(Regex("\n- "))
            .joinToString("", "<ul>", "</ul>") { "<li>${it.replace(Regex("\\s*\n\\s*"), " ")}</li>" }
    }
}

// `./gradlew runIde -PideProject=<directory>` opens a project; the page can be inspected at http://localhost:9229.
tasks.runIde {
    args(listOfNotNull(providers.gradleProperty("ideProject").orNull))
    jvmArgs(
        "-Didea.trust.all.projects=true",
        "-Dide.show.tips.on.startup.default.value=false",
        "-Dide.browser.jcef.debug.port=9229",
    )
}
