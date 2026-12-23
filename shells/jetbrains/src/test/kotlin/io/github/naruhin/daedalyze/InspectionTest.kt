package io.github.naruhin.daedalyze

import com.intellij.testFramework.fixtures.BasePlatformTestCase

class InspectionTest : BasePlatformTestCase() {
    private fun check(name: String, text: String, line: Int = 1): List<String> {
        myFixture.enableInspections(HarnessInspection())
        val file = myFixture.configureByText(name, text)
        HarnessService.of(project).findingsProvider = { if (it == file.virtualFile) listOf(FileFinding(line, Severity.WARNING, "triggers/x", "No description")) else emptyList() }
        return myFixture.doHighlighting().filter { it.description?.contains("triggers/x") == true }
            .map { "${it.severity.name} ${it.text}" }
    }

    fun `test marks the line in a plain text file`() = assertEquals(listOf("WARNING second"), check("a.txt", "first\nsecond\n"))

    fun `test marks front matter in Markdown`() = assertEquals(listOf("WARNING name: a"), check("SKILL.md", "---\nname: a\n---\n\nHi\n"))

    fun `test marks the first line in Markdown`() = assertEquals(listOf("WARNING ---"), check("SKILL.md", "---\nname: a\n---\n\nHi\n", 0))
}
