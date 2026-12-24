package com.drdoom.mobile.files

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import org.json.JSONArray
import org.json.JSONObject

data class FileHit(val name: String, val uri: String, val mime: String, val size: Long)

/**
 * Approved folders through the Storage Access Framework.
 *
 * The user picks each folder with Android's folder picker. The app keeps the
 * persistent URI grant and searches only inside those trees. It cannot read
 * anything else on the phone.
 */
class FileStore(private val context: Context) {
    private val prefs = context.getSharedPreferences("victor_files", Context.MODE_PRIVATE)

    fun approvedFolders(): List<Pair<String, String>> {
        val raw = prefs.getString("folders", null) ?: return emptyList()
        return try {
            val array = JSONArray(raw)
            (0 until array.length()).mapNotNull { index ->
                val item = array.optJSONObject(index) ?: return@mapNotNull null
                val uri = item.optString("uri")
                if (uri.isBlank()) null else uri to item.optString("name", "Folder")
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun saveFolders(list: List<Pair<String, String>>) {
        val array = JSONArray()
        list.forEach { array.put(JSONObject().put("uri", it.first).put("name", it.second)) }
        prefs.edit().putString("folders", array.toString()).apply()
    }

    fun addFolder(treeUri: Uri): String {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        try {
            context.contentResolver.takePersistableUriPermission(treeUri, flags)
        } catch (_: Exception) {
            try {
                context.contentResolver.takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } catch (_: Exception) {
                /* provider does not offer persistent grants */
            }
        }
        val rawName = Uri.decode(treeUri.lastPathSegment ?: "Folder")
        val name = rawName.substringAfterLast(":").ifBlank { rawName.ifBlank { "Folder" } }
        val list = approvedFolders().toMutableList()
        if (list.none { it.first == treeUri.toString() }) list.add(treeUri.toString() to name)
        saveFolders(list)
        return name
    }

    fun removeFolder(uriString: String) {
        try {
            context.contentResolver.releasePersistableUriPermission(
                Uri.parse(uriString),
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
        } catch (_: Exception) {
            /* already released */
        }
        saveFolders(approvedFolders().filter { it.first != uriString })
    }

    fun search(query: String, limit: Int = 30): List<FileHit> {
        val needle = query.lowercase().trim()
        if (needle.isEmpty()) return emptyList()
        val hits = mutableListOf<FileHit>()
        var checked = 0

        fun walk(tree: Uri, docId: String, depth: Int) {
            if (hits.size >= limit || checked > 400 || depth > 3) return
            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId)
            val projection = arrayOf(
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
            )
            try {
                context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
                    while (cursor.moveToNext() && hits.size < limit && checked <= 400) {
                        checked += 1
                        val id = cursor.getString(0) ?: continue
                        val name = cursor.getString(1) ?: continue
                        val mime = cursor.getString(2).orEmpty()
                        val size = if (cursor.isNull(3)) 0L else cursor.getLong(3)
                        if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                            if (depth < 3) walk(tree, id, depth + 1)
                        } else if (name.lowercase().contains(needle)) {
                            hits.add(FileHit(name, DocumentsContract.buildDocumentUriUsingTree(tree, id).toString(), mime, size))
                        }
                    }
                }
            } catch (_: SecurityException) {
                /* the folder grant was removed */
            } catch (_: Exception) {
                /* provider error */
            }
        }

        for ((uriText, _) in approvedFolders()) {
            if (hits.size >= limit || checked > 400) break
            val tree = try {
                Uri.parse(uriText)
            } catch (_: Exception) {
                continue
            }
            val rootId = try {
                DocumentsContract.getTreeDocumentId(tree)
            } catch (_: Exception) {
                continue
            }
            walk(tree, rootId, 0)
        }
        return hits
    }

    /** Reads a small text file from an approved folder. */
    fun readText(name: String): Pair<Boolean, String> {
        val wanted = name.lowercase().trim()
        if (wanted.isEmpty()) return false to "Tell me the name of the file to read."
        val hits = search(wanted)
        val hit = hits.firstOrNull { it.name.lowercase() == wanted } ?: hits.firstOrNull()
            ?: return false to "I did not find $name in the approved folders on this phone."
        val extension = hit.name.substringAfterLast('.', "").lowercase()
        val textLike = hit.mime.startsWith("text/") || extension in listOf("txt", "md", "csv", "json", "log", "xml")
        if (!textLike) {
            return false to "Only text files can be read in this release. ${hit.name} is ${hit.mime.ifBlank { "not a text file" }}."
        }
        return try {
            context.contentResolver.openInputStream(Uri.parse(hit.uri))?.use { stream ->
                val reader = stream.bufferedReader(Charsets.UTF_8)
                val buffer = CharArray(1024)
                val out = StringBuilder()
                while (out.length < 200_000) {
                    val read = reader.read(buffer)
                    if (read <= 0) break
                    out.append(buffer, 0, read)
                }
                val text = out.toString().trim()
                true to (text.ifEmpty { "${hit.name} is empty." }.take(2000))
            } ?: (false to "Android could not open ${hit.name}.")
        } catch (err: Exception) {
            false to "Could not read ${hit.name}: ${err.message}"
        }
    }

    fun openFile(uri: String, mime: String, name: String): Pair<Boolean, String> {
        return try {
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(Uri.parse(uri), mime.ifBlank { "*/*" })
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true to "Opened $name."
        } catch (_: Exception) {
            false to "No app on this phone can open $name."
        }
    }
}
