package io.github.naruhin.daedalyze

import com.google.gson.JsonObject
import com.intellij.openapi.editor.colors.EditorColorsManager
import com.intellij.ui.ColorUtil
import com.intellij.ui.JBColor
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.NamedColorUtil
import com.intellij.util.ui.UIUtil
import java.awt.Color

/**
 * The colours and fonts of the IDE theme under the names the UI reads: the
 * `--vscode-*` variables of its "ide" theme (packages/ui/src/theme.css).
 * Variables left out fall back to the palette of the UI.
 */
internal object IdeColors {
    private fun variables(): Map<String, String> {
        val panel = UIUtil.getPanelBackground()
        val label = UIUtil.getLabelForeground()
        val border = JBColor.border()
        val link = JBUI.CurrentTheme.Link.Foreground.ENABLED
        val colors = mapOf(
            "editor-background" to panel,
            "editor-foreground" to label,
            "foreground" to label,
            "descriptionForeground" to UIUtil.getContextHelpForeground(),
            "panel-border" to border,
            "widget-border" to border,
            "input-border" to JBColor.namedColor("Component.borderColor", border),
            "input-background" to UIUtil.getTextFieldBackground(),
            "sideBar-background" to UIUtil.getListBackground(),
            "editorWidget-background" to JBColor.namedColor("Popup.background", UIUtil.getListBackground()),
            "list-hoverBackground" to JBUI.CurrentTheme.ActionButton.hoverBackground(),
            "list-activeSelectionBackground" to UIUtil.getListSelectionBackground(true),
            "list-activeSelectionForeground" to NamedColorUtil.getListSelectionForeground(true),
            "focusBorder" to JBUI.CurrentTheme.Focus.focusColor(),
            "textLink-foreground" to link,
            "button-background" to JBUI.CurrentTheme.Button.defaultButtonColorStart(),
            "button-hoverBackground" to JBUI.CurrentTheme.Button.defaultButtonColorEnd(),
            "button-foreground" to JBColor.namedColor("Button.default.foreground", JBColor.WHITE),
            "errorForeground" to NamedColorUtil.getErrorForeground(),
        ).mapValues { (_, color) -> css(color) }
        val fonts = mapOf(
            "font-family" to family(UIUtil.getLabelFont().family, "system-ui, sans-serif"),
            "editor-font-family" to family(EditorColorsManager.getInstance().globalScheme.editorFontName, "monospace"),
            // JCEF scales the page with the IDE already.
            "font-size" to "13px",
        )
        return colors + fonts
    }

    private fun css(color: Color): String =
        if (color.alpha == 255) "#${ColorUtil.toHex(color)}"
        else "rgb(${color.red} ${color.green} ${color.blue} / ${color.alpha * 100 / 255}%)"

    /** Font names that start with a dot are private to macOS. */
    private fun family(name: String, fallback: String): String =
        if (name.startsWith(".")) fallback else "\"${name.replace(Regex("[\"\\\\]"), "")}\", $fallback"

    /** A script that applies the current IDE theme; the page redraws its charts on the change. */
    fun script(): String {
        val values = JsonObject().apply { variables().forEach { (name, value) -> addProperty("--vscode-$name", value) } }
        val scheme = if (JBColor.isBright()) "vscode-light" else "vscode-dark"
        return """
            for (const [name, value] of Object.entries($values)) document.documentElement.style.setProperty(name, value);
            document.body.classList.remove("vscode-light", "vscode-dark");
            document.body.classList.add("$scheme");
        """.trimIndent()
    }
}
