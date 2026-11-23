package dev.feedbouncer.app

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/** Runs the same vectors as extension/test/shared.test.ts. Run: ./gradlew test */
class PrefilterTest {
    private fun JSONArray.strings() = (0 until length()).map { getString(it) }

    @Test
    fun matchesSharedTestVectors() {
        // Gradle runs unit tests with the module dir (android/app) as working directory.
        val json = JSONObject(File("../../shared/testvectors.json").readText())
        val allRules = json.getJSONArray("rules").let { arr ->
            (0 until arr.length()).map { arr.getJSONObject(it) }.associate { r ->
                val c = r.getJSONObject("compiled")
                r.getString("id") to Rule(
                    id = r.getString("id"), text = r.getString("text"), type = r.getString("type"),
                    enabled = r.getBoolean("enabled"), version = r.getInt("version"),
                    compiled = CompiledRule(
                        keywords = c.getJSONArray("keywords").strings(), entities = c.getJSONArray("entities").strings(),
                        subreddits = c.optJSONArray("subreddits")?.strings() ?: emptyList(),
                    ),
                )
            }
        }
        val cases = json.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val p = case.getJSONObject("post")
            val post = Post("p", "android-notif", "", p.optString("text"),
                p.optString("linkTitle").ifEmpty { null }, p.optString("alt").ifEmpty { null },
                p.optString("subreddit").ifEmpty { null })
            val rules = case.getJSONArray("rules").strings().map { allRules.getValue(it) }
            val expect = case.getJSONObject("expect")
            val expected = when (expect.getString("decision")) {
                "hide" -> Prefilter.Hide(expect.getString("ruleId"), expect.getString("reason"))
                "model" -> Prefilter.Model
                else -> Prefilter.Show
            }
            assertEquals(case.getString("name"), expected, prefilter(post, rules))
        }
    }
}
