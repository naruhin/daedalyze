package io.github.naruhin.daedalyze

import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ToggleAction
import com.intellij.testFramework.TestActionEvent
import com.intellij.testFramework.fixtures.BasePlatformTestCase

class AutoImportTest : BasePlatformTestCase() {
    override fun tearDown() {
        try {
            AutoImport.set(project, false)
        } finally {
            super.tearDown()
        }
    }

    fun `test is off until the action switches it on for the project`() {
        val action = ActionManager.getInstance().getAction("Daedalyze.AutoImport") as ToggleAction
        val event = TestActionEvent.createTestEvent(action) { if (com.intellij.openapi.actionSystem.CommonDataKeys.PROJECT.`is`(it)) project else null }
        assertFalse(AutoImport.isOn(project))
        assertFalse(action.isSelected(event))
        action.setSelected(event, true)
        assertTrue(AutoImport.isOn(project))
        assertTrue(action.isSelected(event))
        action.setSelected(event, false)
        assertFalse(AutoImport.isOn(project))
    }

    fun `test speaks only of new sessions`() =
        assertEquals(listOf(null, "1 new session imported.", "7 new sessions imported."), listOf(0, 1, 7).map(AutoImport::message))

    fun `test speaks only of errors nothing else reports`() =
        assertEquals(
            listOf(false, false, false, true),
            listOf(RpcCodes.BUSY, RpcCodes.CANCELLED, RpcCodes.UNAVAILABLE, -32603).map { AutoImport.isNews(RpcException(it, "x")) },
        )
}
