using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static partial class Farm
    {
        /// <summary>要求取料配置必须由同株、同 tag、同本地 Storage 的唯一输入承担。</summary>
        internal static string FertilizationDeliveryStatus(int sameTagComponentCount,
            int localStorageMatchCount, int sameTagInputCount)
        {
            if (sameTagComponentCount < 0 || localStorageMatchCount < 0 || sameTagInputCount < 0 ||
                localStorageMatchCount > sameTagComponentCount || sameTagInputCount == 0)
                return "indeterminate";
            if (sameTagComponentCount == 0) return "missing";
            if (localStorageMatchCount == 0) return "unbound";
            if (localStorageMatchCount > 1 || sameTagInputCount > 1) return "ambiguous";
            return "valid";
        }

        /// <summary>只在匹配唯一且原生配置有限时暴露值，取料清单不表示已可送达。</summary>
        internal static JObject FertilizationDeliverySnapshot(string status,
            float? refillBelowKg, float? targetKg, float? minimumKg,
            bool? fillToMinimumMass, bool? fillToCapacity, bool? paused, bool? hasFetchList)
        {
            if (status != "valid") return new JObject { ["status"] = status };
            if (!Finite(refillBelowKg) || !Finite(targetKg) || !Finite(minimumKg) ||
                !fillToMinimumMass.HasValue || !fillToCapacity.HasValue || !paused.HasValue || !hasFetchList.HasValue)
                return new JObject { ["status"] = "indeterminate" };
            return new JObject {
                ["status"] = "valid",
                ["refillBelowKg"] = refillBelowKg.Value,
                ["targetKg"] = targetKg.Value,
                ["minimumKg"] = minimumKg.Value,
                ["fillToMinimumMass"] = fillToMinimumMass.Value,
                ["fillToCapacity"] = fillToCapacity.Value,
                ["paused"] = paused.Value,
                ["hasFetchList"] = hasFetchList.Value
            };
        }

        private static bool Finite(float? value)
        {
            return value.HasValue && !float.IsNaN(value.Value) && !float.IsInfinity(value.Value);
        }

        /// <summary>未绑定本地储存时不暴露原生状态或把本地库存说成零。</summary>
        internal static JObject FertilizationSnapshot(bool available, bool localStorage,
            bool? nativeIsFertilized, IEnumerable<JObject> inputs)
        {
            var result = new JObject { ["available"] = available };
            if (!available) return result;
            result["localStorage"] = localStorage;
            if (!localStorage) return result;
            if (nativeIsFertilized.HasValue) result["nativeIsFertilized"] = nativeIsFertilized.Value;
            if (inputs != null) result["inputs"] = new JArray(inputs);
            return result;
        }

        /// <summary>按原生需求 tag 汇总本地固体肥料及其可测温度。</summary>
        internal static JObject FertilizationInput(string tag, float baseRate,
            IEnumerable<(float kg, float kelvin)> matches)
        {
            return IrrigationInput(tag, baseRate, null, matches);
        }
    }
}
