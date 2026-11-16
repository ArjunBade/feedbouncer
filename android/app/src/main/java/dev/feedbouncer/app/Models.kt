package dev.feedbouncer.app

import com.google.firebase.Firebase
import com.google.firebase.ai.DownloadStatus
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.InferenceSource
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.OnDeviceModelStatus
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.Tool
import com.google.firebase.remoteconfig.remoteConfig
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import org.json.JSONArray
import org.json.JSONObject

/**
 * All Firebase AI Logic usage on Android (mirror of extension/src/offscreen/models.ts).
 *   classifier — ONLY_ON_DEVICE (Gemini Nano through ML Kit). Sees notification text. Never the cloud.
 *   compiler   — cloud + Google Search grounding. Sees only the rule text the user typed.
 *   fixer      — PREFER_IN_CLOUD. Sees only posts the user explicitly chose to send.
 */
@OptIn(PublicPreviewAPI::class)
object Models {
    private val ai get() = Firebase.ai(backend = GenerativeBackend.googleAI())
    private fun config(key: String) = Firebase.remoteConfig.getString(key)
    private fun cloudModel() = config("cloud_model").ifBlank { "gemini-3.1-flash-lite" }

    // modelName is required by the API but unused in ONLY_ON_DEVICE mode: there is no cloud fallback.
    private val classifier by lazy {
        ai.generativeModel(
            modelName = cloudModel(),
            onDeviceConfig = OnDeviceConfig(mode = InferenceMode.ONLY_ON_DEVICE, maxOutputTokens = 256),
        )
    }

    data class RawVerdict(val hide: Boolean, val ruleId: String?, val reason: String?)

    suspend fun deviceStatus(): OnDeviceModelStatus =
        runCatching { classifier.onDeviceExtension?.checkStatus() }.getOrNull() ?: OnDeviceModelStatus.UNAVAILABLE

    fun downloadDeviceModel(): Flow<DownloadStatus> = classifier.onDeviceExtension?.download() ?: emptyFlow()

    /**
     * Classify one notification on-device. Returns null when the model is unavailable or its answer
     * is invalid — the caller then leaves the notification alone (never block on errors).
     */
    suspend fun classify(post: Post, rules: List<Rule>): RawVerdict? {
        val active = rules.filter { it.enabled }
        val maxChars = Firebase.remoteConfig.getLong("max_post_chars").toInt().takeIf { it > 0 } ?: 400
        val prompt = Prompts.render(
            config("classifier_prompt").ifBlank { Prompts.CLASSIFIER },
            mapOf(
                // Short aliases: a small model copies "r1" far more reliably than a long id.
                "rules" to active.mapIndexed { i, r ->
                    mapOf(
                        "id" to "r${i + 1}", "type" to r.type, "text" to r.text,
                        "summary" to (r.compiled?.summary ?: ""),
                        "hideExamples" to (r.compiled?.hideExamples ?: emptyList()),
                        "showExamples" to (r.compiled?.showExamples ?: emptyList()),
                    )
                },
                "posts" to listOf(mapOf("id" to "1", "text" to post.text.take(maxChars).replace("<", "‹"))),
            ),
        )
        val response = classifier.generateContent(prompt)
        // Belt and braces for non-negotiable rule 1: only on-device answers are ever used.
        if (response.inferenceSource != InferenceSource.ON_DEVICE) return null
        val text = response.text ?: return null
        return runCatching {
            val item = JSONArray(text.substring(text.indexOf('['), text.lastIndexOf(']') + 1)).getJSONObject(0)
            val hide = item.getBoolean("hide")
            val index = item.optString("ruleId").removePrefix("r").toIntOrNull()?.minus(1)
            val rule = index?.let { active.getOrNull(it) } ?: active.singleOrNull()
            RawVerdict(hide, if (hide) rule?.id else null, if (hide) item.optString("reason").take(80) else null)
        }.getOrNull()
    }

    data class Compiled(val rule: CompiledRule, val type: String, val searchEntryPointHtml: String?)

    suspend fun compile(ruleText: String): Compiled {
        val model = ai.generativeModel(modelName = cloudModel(), tools = listOf(Tool.googleSearch()))
        val prompt = Prompts.render(config("compiler_prompt").ifBlank { Prompts.COMPILER }, mapOf("ruleText" to ruleText))
        val response = model.generateContent(prompt)
        val (compiled, type) = Prompts.parseCompiled(response.text.orEmpty())
        // Present only when the model actually searched; must be rendered next to the compiled rule.
        val html = response.candidates.firstOrNull()?.groundingMetadata?.searchEntryPoint?.renderedContent
        return Compiled(compiled, type ?: "topic", html)
    }

    /** [flagged] = (post text, "hide" | "show") pairs the user explicitly confirmed sending. */
    suspend fun fix(rule: Rule, flagged: List<Pair<String, String>>): CompiledRule {
        val model = ai.generativeModel(
            modelName = cloudModel(),
            onDeviceConfig = OnDeviceConfig(mode = InferenceMode.PREFER_IN_CLOUD),
        )
        val prompt = Prompts.render(
            config("fixer_prompt").ifBlank { Prompts.FIXER },
            mapOf(
                "ruleText" to rule.text,
                "compiledJson" to JSONObject(rule.toMap()["compiled"] as? Map<*, *> ?: emptyMap<String, Any>()).toString(),
                "flaggedPosts" to JSONArray(flagged.map { JSONObject(mapOf("post" to it.first, "shouldBe" to it.second)) }).toString(),
            ),
        )
        return Prompts.parseCompiled(model.generateContent(prompt).text.orEmpty()).first
    }
}
