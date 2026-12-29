using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static partial class Farm
    {
        internal static readonly string[] CareEffectIds = {
            "FarmTinker", "DivergentCropTended", "DivergentCropTendedWorm", "ButterflyPollinated"
        };

        /// <summary>空字典表示已读取且无目标效果，null 表示无法读取。</summary>
        internal static JObject PlantCareSnapshot(IDictionary<string, float?> effects)
        {
            var active = new JArray();
            if (effects != null)
                foreach (string id in CareEffectIds)
                    if (effects.TryGetValue(id, out float? seconds))
                        active.Add(new JObject {
                            ["id"] = id,
                            ["remainingSeconds"] = seconds.HasValue && !float.IsNaN(seconds.Value) &&
                                !float.IsInfinity(seconds.Value) && seconds.Value >= 0
                                ? new JValue(seconds.Value) : JValue.CreateNull()
                        });
            return new JObject { ["available"] = effects != null, ["active"] = active };
        }
    }
}
