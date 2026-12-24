package com.drdoom.mobile.data

import android.content.Context
import org.json.JSONObject

data class SharedMemory(
    val callMe: String,
    val responseStyle: String,
    val language: String,
    val facts: List<String>,
    val syncedAt: String,
)

/**
 * Safe shared profile and approved memory facts pushed from the PC.
 *
 * Only strings the PC chose to share arrive here: preferred name, response
 * style, language and approved facts. Device permissions, keys, contacts and
 * audio never come through this path.
 */
class SyncStore(context: Context) {
    private val prefs = context.getSharedPreferences("victor_sync", Context.MODE_PRIVATE)

    fun save(data: JSONObject): SharedMemory {
        prefs.edit().putString("data", data.toString()).apply()
        return current()
    }

    fun current(): SharedMemory {
        val raw = prefs.getString("data", null) ?: return SharedMemory("", "", "", emptyList(), "")
        return try {
            val json = JSONObject(raw)
            val prefsObj = json.optJSONObject("prefs") ?: JSONObject()
            val facts = mutableListOf<String>()
            val array = json.optJSONArray("memory")
            if (array != null) {
                for (i in 0 until array.length()) {
                    val item = array.optJSONObject(i) ?: continue
                    val text = item.optString("text").trim()
                    if (text.isNotEmpty() && !facts.contains(text)) facts.add(text)
                }
            }
            SharedMemory(
                prefsObj.optString("callMe"),
                prefsObj.optString("responseStyle"),
                prefsObj.optString("language"),
                facts,
                json.optString("at"),
            )
        } catch (_: Exception) {
            SharedMemory("", "", "", emptyList(), "")
        }
    }

    fun hasData(): Boolean = prefs.getString("data", null) != null

    fun clear() {
        prefs.edit().remove("data").apply()
    }
}
