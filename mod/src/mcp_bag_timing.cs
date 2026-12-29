using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>使用 BaggedStates 的单精度原生时间。达到时限不表示已经脱袋或已经入池。</summary>
    internal static class BagTiming
    {
        internal static JObject Describe(float now, float start, float timeout, bool stored)
        {
            if (!(start > 0f) || !(now >= start) || !(timeout > 0f) ||
                float.IsInfinity(now) || float.IsInfinity(timeout)) return null;
            float elapsed = now - start;
            return new JObject
            {
                ["startSeconds"] = start, ["timeoutSeconds"] = timeout,
                ["elapsedSeconds"] = elapsed, ["remainingSeconds"] = System.Math.Max(0f, timeout - elapsed),
                ["stored"] = stored, ["timeAndStoragePermitEscape"] = !stored && elapsed >= timeout
            };
        }
    }
}
