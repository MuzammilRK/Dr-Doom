package com.drdoom.mobile.contacts

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.ContactsContract
import androidx.core.content.ContextCompat

data class ContactMatch(val name: String, val numbers: List<String>)

/**
 * Contact lookup through Android's contacts provider.
 * Reads only contacts the user granted with READ_CONTACTS. Nothing is stored
 * or sent to the PC: search results stay on this phone.
 */
class ContactResolver(private val context: Context) {
    fun hasPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED

    fun search(query: String): List<ContactMatch> {
        if (!hasPermission()) return emptyList()
        val wanted = query.trim().replace("%", "").replace("_", "")
        if (wanted.length < 2) return emptyList()
        val rows = LinkedHashMap<String, Pair<String, MutableList<String>>>()
        val projection = arrayOf(
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER,
        )
        try {
            context.contentResolver.query(
                ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                projection,
                "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?",
                arrayOf("%$wanted%"),
                "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} COLLATE NOCASE ASC",
            )?.use { cursor ->
                val nameIndex = cursor.getColumnIndex(projection[0])
                val numberIndex = cursor.getColumnIndex(projection[1])
                while (cursor.moveToNext() && rows.size < 25) {
                    if (nameIndex < 0 || numberIndex < 0) continue
                    val name = cursor.getString(nameIndex)?.trim().orEmpty()
                    val number = cursor.getString(numberIndex)?.trim().orEmpty()
                    if (name.isEmpty() || number.isEmpty()) continue
                    val key = name.lowercase()
                    val current = rows[key]
                    if (current == null) {
                        rows[key] = name to mutableListOf(number)
                    } else if (!current.second.contains(number)) {
                        current.second.add(number)
                    }
                }
            }
        } catch (_: Exception) {
            return emptyList()
        }
        return rows.values.map { ContactMatch(it.first, it.second) }
    }
}
