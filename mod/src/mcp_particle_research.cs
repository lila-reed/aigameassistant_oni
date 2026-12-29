using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>只输出有效的原生读数；未知值不等于零。</summary>
    internal static class ParticleResearchValues
    {
        internal static void AddNumber(JObject info, string key, float value)
        {
            if (!float.IsNaN(value) && !float.IsInfinity(value) && value >= 0f) info[key] = value;
        }

        internal static void AddPendingFraction(JObject info, float value)
        {
            if (value >= 0f && value < 1f) info["pendingPointFraction"] = value;
        }

        internal static JObject Cell(int cell, int width)
        {
            if (cell < 0 || width <= 0) return null;
            return new JObject { ["x"] = cell % width, ["y"] = cell / width };
        }
    }
}
