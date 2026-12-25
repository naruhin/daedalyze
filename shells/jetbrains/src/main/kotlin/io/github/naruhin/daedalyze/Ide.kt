package io.github.naruhin.daedalyze

import com.intellij.codeInspection.InspectionManager
import com.intellij.codeInspection.LocalInspectionTool
import com.intellij.codeInspection.LocalQuickFix
import com.intellij.codeInspection.ProblemDescriptor
import com.intellij.codeInspection.ProblemHighlightType
import com.intellij.openapi.actionSystem.ActionGroup
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.DumbAwareToggleAction
import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity
import com.intellij.openapi.util.TextRange
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.psi.PsiFile
import com.intellij.ui.components.JBPanelWithEmptyText
import com.intellij.ui.content.ContentFactory
import com.intellij.ui.jcef.JBCefApp

/** Starts the server when the project has a harness, so findings show without opening the panel. */
class HarnessStartup : ProjectActivity {
    override suspend fun execute(project: Project) = HarnessService.of(project).startIfHarness()
}

class HarnessToolWindowFactory : ToolWindowFactory, DumbAware {
    override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
        val service = HarnessService.of(project)
        val panel = if (JBCefApp.isSupported()) HarnessPanel(service) else null
        val component = panel?.component ?: JBPanelWithEmptyText().withEmptyText(
            "This IDE runs without the embedded browser (JCEF). Run `npx @daedalyze/cli ui` to open Daedalyze in a browser.",
        )
        val content = ContentFactory.getInstance().createContent(component, null, false)
        content.isCloseable = false
        if (panel != null) {
            content.setDisposer(panel)
            content.preferredFocusableComponent = component
        }
        toolWindow.contentManager.addContent(content)
        val actions = ActionManager.getInstance()
        toolWindow.setTitleActions(listOfNotNull(actions.getAction("Daedalyze.Reload")))
        toolWindow.setAdditionalGearActions(actions.getAction("Daedalyze.Gear") as? ActionGroup)
    }
}

/** Findings of the analysis at their lines. The work is done by the server; this only shows it. */
class HarnessInspection : LocalInspectionTool() {
    override fun checkFile(file: PsiFile, manager: InspectionManager, isOnTheFly: Boolean): Array<ProblemDescriptor>? {
        // Once per file: Markdown and others have several syntax trees.
        if (file != file.viewProvider.run { getPsi(baseLanguage) }) return null
        val virtual = file.virtualFile ?: return null
        val findings = HarnessService.of(file.project).findingsOf(virtual)
        val document = file.viewProvider.document
        if (findings.isEmpty() || document == null || document.textLength == 0) return null
        return findings.map { finding ->
            // The text may be newer than the analysis.
            val line = finding.line.coerceAtMost(document.lineCount - 1)
            val range = TextRange(document.getLineStartOffset(line), document.getLineEndOffset(line))
                .takeUnless(TextRange::isEmpty) ?: TextRange(0, 1)
            manager.createProblemDescriptor(
                file,
                range,
                "${finding.message} (${finding.code})",
                when (finding.severity) {
                    Severity.ERROR -> ProblemHighlightType.ERROR
                    Severity.WARNING -> ProblemHighlightType.WARNING
                    Severity.INFO -> ProblemHighlightType.WEAK_WARNING
                },
                isOnTheFly,
                *LocalQuickFix.EMPTY_ARRAY,
            )
        }.toTypedArray()
    }
}

abstract class HarnessAction(private val run: (HarnessService) -> Unit) : DumbAwareAction() {
    override fun getActionUpdateThread() = ActionUpdateThread.BGT
    override fun update(event: AnActionEvent) {
        event.presentation.isEnabledAndVisible = event.project != null
    }

    override fun actionPerformed(event: AnActionEvent) {
        event.project?.let { run(HarnessService.of(it)) }
    }
}

class OpenAction : HarnessAction({ it.showPanel() })
class ImportAction : HarnessAction({ it.importLogs() })

/** New sessions of this project are imported when it opens. */
class AutoImportAction : DumbAwareToggleAction() {
    override fun getActionUpdateThread() = ActionUpdateThread.BGT
    override fun update(event: AnActionEvent) {
        super.update(event)
        event.presentation.isEnabledAndVisible = event.project != null
    }

    override fun isSelected(event: AnActionEvent) = event.project?.let(AutoImport::isOn) ?: false
    override fun setSelected(event: AnActionEvent, on: Boolean) {
        event.project?.let { AutoImport.set(it, on) }
    }
}

class ReloadAction : HarnessAction({ it.reloadNow() })
class SettingsAction : HarnessAction({ it.openSettings() })
