package com.drdoom.mobile.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val DoomOrange = Color(0xFFFF7A1A)
val DoomOrangeDeep = Color(0xFFC94A00)
val DoomOrangeSoft = Color(0xFFFFF1E3)
val DoomPurple = Color(0xFF7B4DE0)
val DoomGreen = Color(0xFF1AA37A)
val DoomRed = Color(0xFFD14343)
val DoomInk = Color(0xFF1F2430)
val DoomMuted = Color(0xFF6B7280)
val DoomSoft = Color(0xFFF7F8FA)
val DoomLine = Color(0xFFE6E8EE)

private val DrDoomColors = lightColorScheme(
    primary = DoomOrange,
    onPrimary = Color.White,
    primaryContainer = DoomOrangeSoft,
    onPrimaryContainer = DoomOrangeDeep,
    secondary = DoomPurple,
    onSecondary = Color.White,
    tertiary = DoomGreen,
    onTertiary = Color.White,
    background = Color(0xFFFDFDFE),
    onBackground = DoomInk,
    surface = Color.White,
    onSurface = DoomInk,
    surfaceVariant = DoomSoft,
    onSurfaceVariant = DoomMuted,
    outline = DoomLine,
    error = DoomRed,
    onError = Color.White,
)

@Composable
fun DrDoomTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = DrDoomColors, content = content)
}
