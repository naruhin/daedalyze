package io.github.naruhin.daedalyze

import com.intellij.ide.util.PropertiesComponent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.BaseState
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.SimplePersistentStateComponent
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.openapi.components.service
import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory
import com.intellij.openapi.options.BoundConfigurable
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.DialogPanel
import com.intellij.ui.dsl.builder.AlignX
import com.intellij.ui.dsl.builder.bindItem
import com.intellij.ui.dsl.builder.bindSelected
import com.intellij.ui.dsl.builder.bindText
import com.intellij.ui.dsl.builder.panel
import com.intellij.ui.dsl.builder.toNullableProperty
import com.intellij.ui.dsl.listCellRenderer.textListCellRenderer
import com.intellij.util.messages.Topic

/** Themes of the UI; [id] is `<html data-theme>` (packages/ui/src/theme.ts). */
enum class UiTheme(val id: String, val label: String) {
    IDE("ide", "Follow the IDE theme"),
    LIGHT("light", "Light"),
    DARK("dark", "Dark"),
    DAEDALYZE("daedalyze", "Daedalyze"),
}

/** Application-wide: a project cannot choose the executable that is run. */
@Service(Service.Level.APP)
@State(name = "Daedalyze", storages = [Storage("daedalyze.xml")])
class DaedalyzeSettings : SimplePersistentStateComponent<DaedalyzeSettings.Values>(Values()) {
    class Values : BaseState() {
        var nodePath by string("")
        var userLayer by property(false)
        var theme by enum(UiTheme.IDE)

        /** The tool window was opened once, or introduced: there is nothing to introduce any more. */
        var introduced by property(false)
    }

    fun interface Listener {
        /** [server]: a setting the server was started with changed. */
        fun changed(server: Boolean)
    }

    companion object {
        @Topic.AppLevel
        val TOPIC: Topic<Listener> = Topic.create("Daedalyze settings", Listener::class.java)

        val values: Values get() = service<DaedalyzeSettings>().state
    }
}

/**
 * Whether new sessions are imported when the project opens; off until the user agrees. Kept in
 * the workspace file of the project, which is not shared: a repository cannot agree for the user.
 */
object AutoImport {
    private const val KEY = "io.github.naruhin.daedalyze.autoImport"

    fun isOn(project: Project): Boolean = PropertiesComponent.getInstance(project).getBoolean(KEY, false)

    fun set(project: Project, on: Boolean) = PropertiesComponent.getInstance(project).setValue(KEY, on, false)

    /** What to say about its result; `null` when it brought nothing. */
    fun message(imported: Int): String? = when (imported) {
        0 -> null
        1 -> "1 new session imported."
        else -> "$imported new sessions imported."
    }

    /** An error the user hears of: not that another import runs, nor what is reported by itself. */
    fun isNews(error: RpcException): Boolean =
        error.code != RpcCodes.BUSY && error.code != RpcCodes.CANCELLED && error.code != RpcCodes.UNAVAILABLE
}

class DaedalyzeConfigurable : BoundConfigurable("Daedalyze") {
    override fun createPanel(): DialogPanel {
        val values = DaedalyzeSettings.values
        return panel {
            row("Theme:") {
                comboBox(UiTheme.entries, textListCellRenderer { it?.label })
                    .bindItem(values::theme.toNullableProperty())
                    .comment("Colours of the Daedalyze tool window.")
            }
            row {
                checkBox("Also count your personal files (~/.claude, ~/.codex, ~/.copilot, ~/.cursor, ~/.agents)")
                    .bindSelected(values::userLayer)
                    .comment("Agents load them in every project. Files with credentials are never opened.")
            }
            row("Node.js path:") {
                textFieldWithBrowseButton(FileChooserDescriptorFactory.singleFile())
                    .bindText({ values.nodePath.orEmpty() }, { values.nodePath = it.trim() })
                    .align(AlignX.FILL)
                    .comment("Node.js 22.15 or newer. Empty: <code>node</code> on the PATH, or the copy Daedalyze downloaded.")
            }
        }
    }

    override fun apply() {
        val values = DaedalyzeSettings.values
        val before = values.nodePath to values.userLayer
        super.apply()
        ApplicationManager.getApplication().messageBus.syncPublisher(DaedalyzeSettings.TOPIC)
            .changed(before != (values.nodePath to values.userLayer))
    }
}
