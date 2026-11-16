package dev.feedbouncer.app

import org.json.JSONArray
import org.json.JSONObject

/** Default prompts (same text as extension/src/shared/prompts.ts). Remote Config can override them. */
object Prompts {
    const val CLASSIFIER = """You filter social media posts for a user. For each post decide if ANY rule says to hide it.
Rules:
{{#rules}}- [{{id}}] ({{type}}) {{text}}. Signals: {{summary}}. Hide like: {{hideExamples|first2}}. Keep like: {{showExamples|first2}}.
{{/rules}}
Posts:
{{#posts}}<post id="{{id}}">{{text}}</post>
{{/posts}}
Return a JSON array, one item per post: {"id","hide":true|false,"ruleId":string|null,"reason":"<=8 words"}.
When unsure, hide=false."""

    const val COMPILER = """A user wants to filter their social feed with this rule: "{{ruleText}}".
Use Google Search for current facts (latest chapters/episodes, new names, recent events) when relevant.
Return ONLY JSON:
{"type":"spoiler|topic|mood","keywords":[...<=30, lowercase],"entities":[...<=30],
 "hideExamples":[5 short realistic posts to hide],"showExamples":[5 similar posts to keep],
 "summary":"one line"}
For mood rules (e.g. rage bait) keywords may be empty; describe the pattern in summary."""

    const val FIXER = """Rule: "{{ruleText}}". Current compiled rule: {{compiledJson}}.
These posts were classified wrongly: {{flaggedPosts}}.
Return an improved compiled rule in the same JSON shape."""

    /** Remote Config defaults (subset of firebase/remoteconfig.template.json used on Android). */
    val remoteDefaults: Map<String, Any> = mapOf(
        "cloud_model" to "gemini-3.1-flash-lite",
        "max_post_chars" to 400L,
        "classifier_prompt" to CLASSIFIER,
        "compiler_prompt" to COMPILER,
        "fixer_prompt" to FIXER,
    )

    private val placeholder = Regex("""\{\{(\w+)(?:\|first(\d+))?\}\}""")
    private val section = Regex("""\{\{#(\w+)\}\}([\s\S]*?)\{\{/\1\}\}""")

    private fun fill(tpl: String, data: Map<String, Any?>): String = placeholder.replace(tpl) { m ->
        val key = m.groupValues[1]
        val n = m.groupValues[2].toIntOrNull()
        when (val v = data[key]) {
            null -> if (key in data) "" else m.value
            is List<*> -> (if (n != null) v.take(n) else v).joinToString(" | ") { JSONObject.quote(it.toString()) }
            else -> v.toString()
        }
    }

    /** Tiny mustache subset: {{key}}, {{list|first2}}, {{#items}}…{{/items}} (same as the TS render()). */
    @Suppress("UNCHECKED_CAST")
    fun render(tpl: String, data: Map<String, Any?>): String = section.replace(fill(tpl, data)) { m ->
        (data[m.groupValues[1]] as? List<Map<String, Any?>>).orEmpty().joinToString("") { fill(m.groupValues[2], it) }
    }

    private fun JSONArray?.strings(cap: Int): List<String> =
        if (this == null) emptyList()
        else (0 until length()).mapNotNull { opt(it) as? String }.map { it.trim() }.filter { it.isNotEmpty() }.take(cap)

    /** Validate the compiler/fixer answer. Returns the compiled rule and the suggested type (or null). */
    fun parseCompiled(text: String): Pair<CompiledRule, String?> {
        val start = text.indexOf('{')
        val end = text.lastIndexOf('}')
        require(start != -1 && end > start) { "Compiler returned no JSON" }
        val raw = JSONObject(text.substring(start, end + 1))
        val compiled = CompiledRule(
            keywords = raw.optJSONArray("keywords").strings(30).map { it.lowercase() },
            entities = raw.optJSONArray("entities").strings(30),
            hideExamples = raw.optJSONArray("hideExamples").strings(5),
            showExamples = raw.optJSONArray("showExamples").strings(5),
            summary = raw.optString("summary").trim().take(240),
        )
        require(compiled.summary.isNotEmpty() || compiled.keywords.isNotEmpty() || compiled.entities.isNotEmpty()) {
            "Compiler returned an empty rule"
        }
        return compiled to raw.optString("type").takeIf { it in setOf("spoiler", "topic", "mood") }
    }
}
