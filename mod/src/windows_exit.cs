using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>仅对已核实的 Windows Player 处理 UUM-146676 和 UUM-157903。引擎更新即停用。</summary>
    internal static class WindowsExit
    {
        // Unity 官方 PDB EE3C3755C56E463E9EDB3375E1622C19 age 1。
        // PlatformAccessibilityManager::NotifyUIADestroy 是引擎自身的静态无参清理函数。
        // Windows 版 6000.3.17f1 的静态析构可能晚于窗口对象销毁，提前在主线程调用。
        private const string PlayerHash = "B3938532FD45862E2683BE7BFD9A7AF6C238330C5B0C1B88470EEF8840026644";
        private const int NotifyRva = 0xB1A4A0;
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate void NotifyDestroy();

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr GetModuleHandle(string name);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern uint GetModuleFileName(IntPtr module, StringBuilder name, int capacity);
        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr previous, string className, string title);
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr processId);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibraryEx(string path, IntPtr file, uint flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, ExactSpelling = true)]
        private static extern IntPtr GetProcAddress(IntPtr module, string name);
        [UnmanagedFunctionPointer(CallingConvention.Winapi)]
        private delegate bool BeginClosing(IntPtr window);

        internal static void Install()
        {
            if (Application.platform != RuntimePlatform.WindowsPlayer || IntPtr.Size != 8 ||
                Application.unityVersion != "6000.3.17f1" ||
                Environment.GetEnvironmentVariable("LILA_ONI_DISABLE_UIA_WORKAROUND") == "1") return;
            try
            {
                var module = GetModuleHandle("UnityPlayer.dll");
                var path = new StringBuilder(1024);
                if (module == IntPtr.Zero) return;
                uint size = GetModuleFileName(module, path, path.Capacity);
                if (size == 0 || size >= path.Capacity) return;
                using (var input = File.OpenRead(path.ToString()))
                using (var sha = SHA256.Create())
                {
                    if (BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "") != PlayerHash) return;
                }
                var notify = Marshal.GetDelegateForFunctionPointer<NotifyDestroy>(IntPtr.Add(module, NotifyRva));
                uint mainThread = GetCurrentThreadId();
                Application.quitting += () => OnQuit(module, mainThread, notify);
                Debug.Log("[Lila.OniMcp] Windows UI Automation exit workaround ready");
            }
            catch (Exception error) { Debug.LogWarning("[Lila.OniMcp] Exit workaround unavailable: " + error.Message); }
        }

        private static void OnQuit(IntPtr module, uint mainThread, NotifyDestroy notify)
        {
            try
            {
                if (mainThread != GetCurrentThreadId() || module != GetModuleHandle("UnityPlayer.dll")) return;
                // quitting 不可取消。仅在此时安装窗口回调，最后一次消息分派可能晚于 Mono 卸载。
                var window = IntPtr.Zero;
                while ((window = FindWindowEx(IntPtr.Zero, window, "UnityWndClass", null)) != IntPtr.Zero)
                {
                    if (GetWindowThreadProcessId(window, IntPtr.Zero) != mainThread) continue;
                    var path = Path.Combine(Path.GetDirectoryName(typeof(WindowsExit).Assembly.Location),
                        "native", "Lila.OniExit.dll");
                    // 仅从本 MOD 的绝对路径加载，依赖限系统目录。窗口销毁之前不可释放本机回调。
                    var helper = LoadLibraryEx(path, IntPtr.Zero, 0x800 /* LOAD_LIBRARY_SEARCH_SYSTEM32 */);
                    var entry = helper == IntPtr.Zero ? IntPtr.Zero : GetProcAddress(helper, "BeginClosing");
                    bool guarded = entry != IntPtr.Zero && Marshal.GetDelegateForFunctionPointer<BeginClosing>(entry)(window);
                    if (!guarded) Debug.LogWarning("[Lila.OniMcp] Late UI Automation requests not guarded");
                    notify();
                    Debug.Log("[Lila.OniMcp] Windows UI Automation exit cleanup completed, guarded=" + guarded);
                    return;
                }
                Debug.LogWarning("[Lila.OniMcp] No Unity window on the quitting thread");
            }
            catch (Exception error) { Debug.LogWarning("[Lila.OniMcp] Exit cleanup unavailable: " + error.Message); }
        }
    }
}
