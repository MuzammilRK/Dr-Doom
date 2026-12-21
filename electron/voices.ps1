$null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
$list = @([Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | ForEach-Object {
  @{ name = $_.DisplayName; gender = [string]$_.Gender; language = [string]$_.Language }
})
ConvertTo-Json -InputObject $list -Compress
