package com.drdoom.mobile.automation

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager

data class AppInfo(val label: String, val packageName: String)

/**
 * Application registry for launcher apps.
 *
 * Package visibility is limited to apps that show a launcher icon
 * (see <queries> in AndroidManifest.xml). Victor can list and open those
 * apps with a normal Android intent. It cannot read other apps' data.
 */
class AppLauncher(private val context: Context) {
    private var cache: List<AppInfo> = emptyList()
    private var cacheAt = 0L

    fun installedApps(force: Boolean = false): List<AppInfo> {
        if (!force && cache.isNotEmpty() && System.currentTimeMillis() - cacheAt < 60_000) return cache
        val pm = context.packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val resolved = try {
            pm.queryIntentActivities(intent, 0)
        } catch (_: Exception) {
            emptyList()
        }
        cache = resolved
            .map { AppInfo(it.loadLabel(pm).toString(), it.activityInfo.packageName) }
            .filter { it.label.isNotBlank() && it.packageName.isNotBlank() }
            .distinctBy { it.packageName }
            .sortedBy { it.label.lowercase() }
        cacheAt = System.currentTimeMillis()
        return cache
    }

    private fun normal(text: String): String =
        text.lowercase().replace(Regex("[^a-z0-9]+"), " ").trim()

    private fun clean(name: String): String =
        normal(name).removePrefix("the ").removePrefix("app ").removeSuffix(" app").trim()

    fun open(name: String): Pair<Boolean, String> {
        val wanted = clean(name)
        if (wanted.isEmpty()) return false to "Tell me the name of the app to open."
        val apps = installedApps()
        val exact = apps.firstOrNull { normal(it.label) == wanted || normal(it.packageName).endsWith(" $wanted") || it.packageName.equals(wanted, true) }
        if (exact != null) return openPackage(exact.packageName, exact.label)
        val partial = apps.filter { normal(it.label).contains(wanted) || normal(it.label).contains(wanted.replace(" ", "")) }
        if (partial.size == 1) return openPackage(partial[0].packageName, partial[0].label)
        if (partial.size > 1) {
            val names = partial.take(4).joinToString(", ") { it.label }
            return false to "More than one app matches $name: $names."
        }
        return false to "I did not find $name on this phone."
    }

    fun openPackage(packageName: String, label: String? = null): Pair<Boolean, String> {
        val pm = context.packageManager
        val launch = pm.getLaunchIntentForPackage(packageName)
            ?: return false to "${label ?: packageName} has no launch screen."
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            context.startActivity(launch)
            true to "Opened ${label ?: packageName}."
        } catch (err: Exception) {
            false to "Android could not open ${label ?: packageName}: ${err.message}"
        }
    }

    fun launcherApps(): List<AppInfo> = installedApps()
}
