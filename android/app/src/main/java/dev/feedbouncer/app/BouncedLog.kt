package dev.feedbouncer.app

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import org.json.JSONArray
import org.json.JSONObject

private val Context.store by preferencesDataStore("bounced")
private val KEY = stringPreferencesKey("log")
private const val CAP = 200

/** Local log of cancelled notifications: time, app, rule, reason. Never the notification text. */
object BouncedLog {
    private fun parse(json: String?): List<Bounce> {
        val arr = JSONArray(json ?: "[]")
        return (0 until arr.length()).map { arr.getJSONObject(it) }
            .map { Bounce(it.getLong("time"), it.getString("app"), it.getString("ruleId"), it.getString("reason")) }
    }

    fun flow(context: Context): Flow<List<Bounce>> = context.store.data.map { parse(it[KEY]).reversed() }

    suspend fun add(context: Context, bounce: Bounce) {
        context.store.edit { prefs ->
            val items = (parse(prefs[KEY]) + bounce).takeLast(CAP)
            prefs[KEY] = JSONArray(items.map {
                JSONObject().put("time", it.time).put("app", it.app).put("ruleId", it.ruleId).put("reason", it.reason)
            }).toString()
        }
    }
}
