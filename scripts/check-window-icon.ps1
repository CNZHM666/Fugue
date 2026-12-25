param([long]$WindowHandle)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class FugueWindowIcons {
 [DllImport("user32.dll",CharSet=CharSet.Auto)] public static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w, IntPtr l);
 [DllImport("user32.dll",EntryPoint="GetClassLongPtrW")] public static extern IntPtr GetClassLongPtr(IntPtr h,int n);
 [StructLayout(LayoutKind.Sequential)]
 struct PropertyKey { public Guid format; public uint id; }
 [StructLayout(LayoutKind.Explicit,Size=24)]
 struct PropVariant {
   [FieldOffset(0)] public ushort type;
   [FieldOffset(8)] public IntPtr pointer;
 }
 [ComImport,Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
 interface IPropertyStore {
   void GetCount(out uint count);
   void GetAt(uint index,out PropertyKey key);
   void GetValue(ref PropertyKey key,out PropVariant value);
 }
 [DllImport("shell32.dll",PreserveSig=false)]
 static extern void SHGetPropertyStoreForWindow(IntPtr window,ref Guid iid,[MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
 [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant value);
 public static string TaskbarIcon(IntPtr window) {
   var iid=typeof(IPropertyStore).GUID;
   IPropertyStore store;
   SHGetPropertyStoreForWindow(window,ref iid,out store);
   try {
     // PKEY_AppUserModel_RelaunchIconResource is independent of WM_GETICON.
     var key=new PropertyKey{format=new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),id=3};
     PropVariant value;
     store.GetValue(ref key,out value);
     try { return value.type==31?Marshal.PtrToStringUni(value.pointer):"missing"; }
     finally { PropVariantClear(ref value); }
   } finally { Marshal.ReleaseComObject(store); }
 }
}
"@
function Measure-FugueIcon([System.Drawing.Icon]$IconData) {
 if ($null -eq $IconData){return 'empty'}
 $bitmap=$IconData.ToBitmap()
 $pixels=@{}
 for($y=0;$y -lt $bitmap.Height;$y++){for($x=0;$x -lt $bitmap.Width;$x++){
 $c=$bitmap.GetPixel($x,$y)
 if($c.A -gt 180){$key=$c.Name; $pixels[$key]++}
 }}
 $dominant=($pixels.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1).Name
 $bitmap.Dispose()
 return "$($IconData.Width)x$($IconData.Height) $dominant"
}
function Get-FugueIconReport([IntPtr]$handle){
 foreach($kind in 0,1,2){ $i=[FugueWindowIcons]::SendMessage($handle,127,[IntPtr]$kind,[IntPtr]::Zero)
 if($i -ne [IntPtr]::Zero) {Write-Output ("window $kind "+(Measure-FugueIcon ([System.Drawing.Icon]::FromHandle($i))))}else{Write-Output "window $kind missing"} }
 foreach($kind in -14,-34){ $i=[FugueWindowIcons]::GetClassLongPtr($handle,$kind)
 if($i -ne [IntPtr]::Zero) {Write-Output ("class $kind "+(Measure-FugueIcon ([System.Drawing.Icon]::FromHandle($i))))} }
}
Get-FugueIconReport ([IntPtr]$WindowHandle)
Write-Output ("taskbar "+[FugueWindowIcons]::TaskbarIcon([IntPtr]$WindowHandle))
