package dev.feedbouncer.app

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Filters push notifications with the same rules as the Chrome extension.
 * Keyword hits are cancelled immediately; "mood" rules ask the on-device model.
 * PRIVACY: notification text never leaves the device and is never logged or stored.
 */
class NotificationBouncerService : NotificationListenerService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val site = WATCHED[sbn.packageName] ?: return
        if (sbn.isOngoing || site !in RuleRepository.enabledSites.value) return
        val rules = RuleRepository.rules.value
        if (rules.none { it.enabled }) return

        val extras = sbn.notification.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
        val body = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))
            ?.toString().orEmpty()
        if (title.isBlank() && body.isBlank()) return
        val post = Post(id = sbn.key, site = "android-notif", author = title, text = "$title\n$body".trim())

        when (val pre = prefilter(post, rules)) {
            is Prefilter.Hide -> bounce(sbn, pre.ruleId, pre.reason)
            Prefilter.Show -> Unit
            Prefilter.Model -> scope.launch {
                // ONLY_ON_DEVICE. If the model is missing, busy, or blocked in the background this
                // returns null/throws and the notification simply stays. No cloud fallback.
                val verdict = runCatching { Models.classify(post, rules) }.getOrNull() ?: return@launch
                if (verdict.hide) bounce(sbn, verdict.ruleId ?: "unknown", verdict.reason ?: "Matches a rule")
            }
        }
    }

    private fun bounce(sbn: StatusBarNotification, ruleId: String, reason: String) {
        cancelNotification(sbn.key)
        scope.launch {
            BouncedLog.add(applicationContext, Bounce(System.currentTimeMillis(), sbn.packageName, ruleId, reason))
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        /** Package → site key used in settings.enabledSites. */
        val WATCHED = mapOf(
            "com.twitter.android" to "x",
            "com.reddit.frontpage" to "reddit",
            "com.google.android.youtube" to "youtube",
        )
    }
}
