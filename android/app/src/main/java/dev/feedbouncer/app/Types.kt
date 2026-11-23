package dev.feedbouncer.app

// Kotlin mirror of extension/src/shared/types.ts. Keep the two in sync.

data class Post(
    val id: String,
    val site: String, // 'x' | 'reddit' | 'youtube' | 'android-notif'
    val author: String,
    val text: String,
    val linkTitle: String? = null,
    val alt: String? = null,
    val subreddit: String? = null, // reddit only, lowercase, no "r/"
)

data class CompiledRule(
    val keywords: List<String> = emptyList(), // lowercase, matched as whole words/phrases
    val entities: List<String> = emptyList(),
    val hideExamples: List<String> = emptyList(),
    val showExamples: List<String> = emptyList(),
    val summary: String = "",
    val subreddits: List<String> = emptyList(), // lowercase, no "r/": every post in these is hidden
)

data class Rule(
    val id: String,
    val text: String,
    val type: String, // 'spoiler' | 'topic' | 'mood'
    val enabled: Boolean,
    val version: Int,
    val compiled: CompiledRule? = null,
    val compiledAt: Long? = null,
    val searchEntryPointHtml: String? = null,
) {
    /** Firestore document, same shape the extension writes. */
    fun toMap(): Map<String, Any> = buildMap {
        put("id", id); put("text", text); put("type", type); put("enabled", enabled); put("version", version)
        compiled?.let {
            put("compiled", mapOf(
                "keywords" to it.keywords, "entities" to it.entities,
                "hideExamples" to it.hideExamples, "showExamples" to it.showExamples, "summary" to it.summary,
                "subreddits" to it.subreddits,
            ))
        }
        compiledAt?.let { put("compiledAt", it) }
        searchEntryPointHtml?.let { put("searchEntryPointHtml", it) }
    }

    companion object {
        private fun strings(v: Any?) = (v as? List<*>)?.filterIsInstance<String>() ?: emptyList()

        fun fromMap(m: Map<String, Any?>): Rule? {
            val c = m["compiled"] as? Map<*, *>
            return Rule(
                id = m["id"] as? String ?: return null,
                text = m["text"] as? String ?: return null,
                type = m["type"] as? String ?: "topic",
                enabled = m["enabled"] as? Boolean ?: true,
                version = (m["version"] as? Number)?.toInt() ?: 1,
                compiled = c?.let {
                    CompiledRule(strings(it["keywords"]), strings(it["entities"]), strings(it["hideExamples"]),
                        strings(it["showExamples"]), it["summary"] as? String ?: "", strings(it["subreddits"]))
                },
                compiledAt = (m["compiledAt"] as? Number)?.toLong(),
                searchEntryPointHtml = m["searchEntryPointHtml"] as? String,
            )
        }
    }
}

/** One cancelled notification. Deliberately has no title/text field: content is never stored. */
data class Bounce(val time: Long, val app: String, val ruleId: String, val reason: String)
