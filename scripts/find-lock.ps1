param([Parameter(Mandatory = $true)][string]$Path)

$source = @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class RestartManagerQuery {
  [StructLayout(LayoutKind.Sequential)]
  struct RM_UNIQUE_PROCESS {
    public int dwProcessId;
    public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType;
    public uint AppStatus;
    public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }

  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmStartSession(out uint pSessionHandle, int dwSessionFlags, string strSessionKey);

  [DllImport("rstrtmgr.dll")]
  static extern int RmEndSession(uint pSessionHandle);

  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmRegisterResources(uint pSessionHandle, uint nFiles, string[] rgsFilenames, uint nApplications, [In] RM_UNIQUE_PROCESS[] rgApplications, uint nServices, string[] rgsServiceNames);

  [DllImport("rstrtmgr.dll")]
  static extern int RmGetList(uint dwSessionHandle, out uint pnProcInfoNeeded, ref uint pnProcInfo, [In, Out] RM_PROCESS_INFO[] rgAffectedApps, ref uint lpdwRebootReasons);

  public static List<string> Find(string path) {
    var result = new List<string>();
    uint handle;
    string key = Guid.NewGuid().ToString();
    if (RmStartSession(out handle, 0, key) != 0) return result;
    try {
      if (RmRegisterResources(handle, 1, new string[] { path }, 0, null, 0, null) != 0) return result;
      uint needed = 0, count = 0, reasons = 0;
      int res = RmGetList(handle, out needed, ref count, null, ref reasons);
      if (res == 234 && needed > 0) {
        count = needed;
        var apps = new RM_PROCESS_INFO[count];
        res = RmGetList(handle, out needed, ref count, apps, ref reasons);
        if (res == 0) {
          for (int i = 0; i < count; i++) {
            result.Add(apps[i].Process.dwProcessId + " " + apps[i].strAppName);
          }
        }
      }
    } finally {
      RmEndSession(handle);
    }
    return result;
  }
}
"@

Add-Type -TypeDefinition $source
$rows = [RestartManagerQuery]::Find($Path)
if ($rows.Count -eq 0) {
  Write-Output "No locking process found by Restart Manager."
} else {
  foreach ($row in $rows) { Write-Output $row }
}
