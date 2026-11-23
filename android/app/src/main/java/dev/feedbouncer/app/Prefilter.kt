package dev.feedbouncer.app

// Kotlin port of extension/src/shared/prefilter.ts. Both must pass shared/testvectors.json.

sealed interface Prefilter {
    data class Hide(val ruleId: String, val reason: String) : Prefilter
    data object Show : Prefilter
    data object Model : Prefilter
}

private val whitespace = Regex("\\s+")
private fun norm(s: String) = s.lowercase().replace(whitespace, " ").trim()

/** True if [term] occurs in [text] as a whole word/phrase (both already normalised). */
fun hasTerm(text: String, term: String): Boolean {
    if (term.isEmpty()) return false
    var i = text.indexOf(term)
    while (i != -1) {
        val before = text.getOrNull(i - 1)
        val after = text.getOrNull(i + term.length)
        if (before?.isLetterOrDigit() != true && after?.isLetterOrDigit() != true) return true
        i = text.indexOf(term, i + 1)
    }
    return false
}

fun prefilter(post: Post, rules: List<Rule>): Prefilter {
    val text = norm(listOf(post.text, post.linkTitle.orEmpty(), post.alt.orEmpty()).joinToString(" "))
    val sub = post.subreddit?.lowercase()
    var needsModel = false
    for (rule in rules) {
        if (!rule.enabled) continue
        if (rule.type == "mood") needsModel = true
        if (sub != null && rule.compiled?.subreddits?.any { it.lowercase() == sub } == true) {
            return Prefilter.Hide(rule.id, "Matches: r/$sub")
        }
        val terms = rule.compiled?.let { it.keywords + it.entities } ?: emptyList()
        for (raw in terms) {
            if (hasTerm(text, norm(raw))) return Prefilter.Hide(rule.id, "Matches: $raw")
        }
    }
    return if (needsModel) Prefilter.Model else Prefilter.Show
}
