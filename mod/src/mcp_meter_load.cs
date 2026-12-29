using System;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>描述计量阀当前输入固体按件或按质量计算的请求量。</summary>
    internal static class MeterLoad
    {
        /// <summary>试算可运行时的请求量，以及该量全过且复位端为红时的示数增量。</summary>
        internal static JObject Describe(string prefab, int id, float massKg, float massPerUnitKg,
            float units, bool displayedAsUnits, float remaining)
        {
            if (string.IsNullOrWhiteSpace(prefab) || id <= 0 ||
                !FinitePositive(massKg) || !FinitePositive(massPerUnitKg) || !FinitePositive(units) ||
                !Finite(remaining) || remaining < 0f)
                return null;

            float requestedKg;
            if (displayedAsUnits)
                requestedKg = (remaining < units ? (float)Math.Floor(remaining) : units) * massPerUnitKg;
            else
                requestedKg = Math.Min(massKg, remaining);

            float amountIfCounted = requestedKg / massPerUnitKg;
            if (!Finite(requestedKg) || !Finite(amountIfCounted)) return null;

            return new JObject
            {
                ["prefab"] = prefab,
                ["id"] = id,
                ["massKg"] = massKg,
                ["massPerUnitKg"] = massPerUnitKg,
                ["units"] = units,
                ["displayedAsUnits"] = displayedAsUnits,
                ["requestedKg"] = requestedKg,
                ["amountIfCounted"] = amountIfCounted
            };
        }

        private static bool FinitePositive(float value) => Finite(value) && value > 0f;

        private static bool Finite(float value) => !float.IsNaN(value) && !float.IsInfinity(value);
    }
}
