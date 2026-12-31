// Only used by the verified Windows Player build, after Application.quitting.
// Window messages can arrive after Unity has unloaded Mono. Never call managed
// code from this callback, or install it while the player is still running.
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <commctrl.h>

static LRESULT CALLBACK closing_window(HWND window, UINT message, WPARAM wparam,
                                        LPARAM lparam, UINT_PTR id, DWORD_PTR data)
{
    (void)data;
    // UiaRootObjectId is -25. Leave all other object and window messages alone.
    if (message == WM_GETOBJECT && (LONG)lparam == -25)
        return 0;
    if (message == WM_NCDESTROY)
        RemoveWindowSubclass(window, closing_window, id);
    return DefSubclassProc(window, message, wparam, lparam);
}

__declspec(dllexport) BOOL WINAPI BeginClosing(HWND window)
{
    if (!window || GetWindowThreadProcessId(window, NULL) != GetCurrentThreadId())
        return FALSE;
    return SetWindowSubclass(window, closing_window, 1, 0);
}
